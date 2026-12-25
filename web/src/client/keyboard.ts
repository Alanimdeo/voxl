// Keyboard, IME and paste input. Keys are sent as X keysyms; the server maps them to
// keycodes, so the browser's layout decides what each key types.
import { Bin, cmd } from '../protocol';
import { resolveMapping, targetKeysym } from './keymap';
import type { App } from './app';
import type { Clipboard } from './clipboard';

const NAMED: Record<string, number> = {
	Backspace: 0xff08,
	Tab: 0xff09,
	Enter: 0xff0d,
	Escape: 0xff1b,
	Delete: 0xffff,
	Home: 0xff50,
	ArrowLeft: 0xff51,
	ArrowUp: 0xff52,
	ArrowRight: 0xff53,
	ArrowDown: 0xff54,
	PageUp: 0xff55,
	PageDown: 0xff56,
	End: 0xff57,
	Insert: 0xff63,
	CapsLock: 0xffe5,
	NumLock: 0xff7f,
	ScrollLock: 0xff14,
	Pause: 0xff13,
	PrintScreen: 0xff61,
	ContextMenu: 0xff67,
	AltGraph: 0xfe03,
	' ': 0x20,
};
for (let i = 1; i <= 24; i++) NAMED['F' + i] = 0xffbd + i;
const XK_BACKSPACE = 0xff08,
	XK_RETURN = 0xff0d,
	XK_DELETE = 0xffff;

// US QWERTY characters (plain, shifted) of the punctuation keys, by KeyboardEvent.code.
const QWERTY_PUNCT: Record<string, [string, string]> = {
	Backquote: ['`', '~'],
	Minus: ['-', '_'],
	Equal: ['=', '+'],
	BracketLeft: ['[', '{'],
	BracketRight: [']', '}'],
	Backslash: ['\\', '|'],
	Semicolon: [';', ':'],
	Quote: ["'", '"'],
	Comma: [',', '<'],
	Period: ['.', '>'],
	Slash: ['/', '?'],
};

/**
 * The key a shortcut names. With Control or Command held, a non-Latin layout reports
 * its own letters (Control+W arrives as "ц" in Russian), which desktop apps don't
 * match against their shortcuts; use the US QWERTY character of the physical key, as
 * native desktops do. Latin layouts and AltGr input are left alone.
 */
function shortcutKey(e: KeyboardEvent): string {
	const k = e.key;
	if (!(e.ctrlKey || e.metaKey) || e.getModifierState('AltGraph')) return k;
	if ([...k].length !== 1 || !/\p{L}/u.test(k) || /\p{Script=Latin}/u.test(k))
		return k;
	const letter = /^Key([A-Z])$/.exec(e.code)?.[1];
	if (letter) return e.shiftKey ? letter : letter.toLowerCase();
	return QWERTY_PUNCT[e.code]?.[e.shiftKey ? 1 : 0] ?? k;
}

/** Keysym of a printable character (Latin-1 directly, Unicode via 0x01000000 + code point). */
const charKeysym = (cp: number) =>
	(cp >= 0x20 && cp <= 0x7e) || (cp >= 0xa0 && cp <= 0xff)
		? cp
		: 0x01000000 + cp;

async function toPng(file: File): Promise<ArrayBuffer> {
	if (file.type === 'image/png') return file.arrayBuffer();
	const bmp = await createImageBitmap(file);
	const c = new OffscreenCanvas(bmp.width, bmp.height);
	c.getContext('2d')!.drawImage(bmp, 0, 0);
	return (await c.convertToBlob({ type: 'image/png' })).arrayBuffer();
}

export function setupKeyboard(
	app: App,
	clipboard: Clipboard,
	onInteract: () => void
) {
	const { kbd, surface, send, isMac } = app;
	const XK_CONTROL_L = 0xffe3,
		XK_CONTROL_R = 0xffe4,
		XK_SUPER_L = 0xffeb,
		XK_SUPER_R = 0xffec;
	const BY_CODE: Record<string, number> = {
		ShiftLeft: 0xffe1,
		ShiftRight: 0xffe2,
		AltLeft: 0xffe9,
		AltRight: 0xffea,
		NumpadEnter: 0xff0d,
	};
	// The shortcut key is Command on a Mac and Control elsewhere. Linux desktops get
	// Control for a Mac viewer's Command; a Mac desktop gets Command for another
	// viewer's Control (and Control for its Windows/Super key). Literal mode (the
	// toolbar toggle) sends Control and Meta/Super as themselves, so shortcuts the
	// desktop binds to Control stay reachable from a Windows keyboard.
	function modifierKeysym(code: string): number | undefined {
		const isCtrl = code.startsWith('Control');
		const isMeta = code.startsWith('Meta') || code.startsWith('OS');
		if (!isCtrl && !isMeta) return undefined;
		const right = code.endsWith('Right');
		const ctrl = right ? XK_CONTROL_R : XK_CONTROL_L;
		const sup = right ? XK_SUPER_R : XK_SUPER_L;
		if (app.literalMods) return isCtrl ? ctrl : sup;
		if (app.remoteMac) return isMac === isCtrl ? ctrl : sup;
		if (isMac && code.startsWith('Meta')) return ctrl;
		return isCtrl ? ctrl : sup;
	}

	// Host-IME mode sends these main-block keys by position (KeyboardEvent.code)
	// so the desktop's layout/IME, not the client's, decides the character.
	// Named keys keep the keysym path below; modifiers always do.
	const POSITIONAL = new Set([...Object.keys(QWERTY_PUNCT), 'IntlBackslash']);
	const isPositional = (code: string) =>
		/^Key[A-Z]$/.test(code) || /^Digit\d$/.test(code) || POSITIONAL.has(code);

	function keysymOf(e: KeyboardEvent): number {
		const mod = modifierKeysym(e.code);
		if (mod !== undefined) return mod;
		if (BY_CODE[e.code] !== undefined) {
			if (e.code === 'AltRight' && e.key === 'AltGraph') return 0xfe03;
			return BY_CODE[e.code];
		}
		const k = shortcutKey(e);
		if (NAMED[k] !== undefined) return NAMED[k];
		if (!k || k === 'Dead' || k === 'Unidentified' || k === 'Process') return 0;
		if ([...k].length !== 1) return 0;
		return charKeysym(k.codePointAt(0)!);
	}

	const down = new Map<string, number>(); // code -> keysym
	const downPos = new Set<string>(); // codes held by position (host-IME mode)
	let pendingPaste: {
		code: string;
		ks: number;
		pos: boolean;
		tap: boolean;
		timer: ReturnType<typeof setTimeout>;
	} | null = null;
	// A composition started from the physical keyboard: its finished text is
	// discarded in host-IME mode (the host composed from the positions already).
	let physicalComp = false;
	const press = (code: string, ks: number) => {
		down.set(code, ks);
		send(cmd.key(ks, true));
	};
	const pressPos = (code: string) => {
		downPos.add(code);
		send(cmd.posKey(code, true));
	};
	const tap = (ks: number) => {
		send(cmd.key(ks, true));
		send(cmd.key(ks, false));
	};
	const tapPos = (code: string) => {
		send(cmd.posKey(code, true));
		send(cmd.posKey(code, false));
	};
	function release(code: string) {
		if (downPos.delete(code)) {
			send(cmd.posKey(code, false));
			return;
		}
		const ks = down.get(code);
		if (ks === undefined) return;
		down.delete(code);
		send(cmd.key(ks, false));
	}
	function releaseAll() {
		down.clear();
		downPos.clear();
		physicalComp = false;
		if (pendingPaste) clearTimeout(pendingPaste.timer);
		pendingPaste = null;
		send(cmd.releaseAll);
	}
	function flushPaste() {
		if (!pendingPaste) return;
		const p = pendingPaste;
		pendingPaste = null;
		clearTimeout(p.timer);
		if (p.tap) {
			if (p.pos) tapPos(p.code);
			else tap(p.ks);
		} else if (p.pos) pressPos(p.code);
		else press(p.code, p.ks);
	}

	function onKeyDown(e: KeyboardEvent) {
		// In host-IME mode composing keydowns still carry the physical code, and
		// forwarding it lets the desktop's IME compose; the client's own
		// composition (in the hidden textarea) is discarded on compositionend.
		if (e.isComposing && !app.hostIme) return;
		if (e.isComposing) physicalComp = true;
		onInteract();
		// A mapping for this physical key wins over both the character and the
		// host-IME positional paths. It is skipped while Ctrl/Alt/Meta is held
		// or during composition (see resolveMapping), so chords and IME input
		// keep their usual meaning.
		const mappedTarget = resolveMapping(app.keymap ?? {}, e.code, e);
		const mappedKs =
			mappedTarget !== undefined ? targetKeysym(mappedTarget) : undefined;
		const pos = mappedKs === undefined && app.hostIme && isPositional(e.code);
		const ks = mappedKs !== undefined ? mappedKs : pos ? 0 : keysymOf(e);
		if (!pos && !ks) return;
		// The local key that lands as the desktop's primary shortcut modifier:
		// with swapped modifiers that is the viewer's own shortcut key, with
		// literal modifiers it is the one named like the desktop's.
		const accel = app.literalMods
			? app.remoteMac
				? e.metaKey
				: e.ctrlKey
			: isMac
				? e.metaKey
				: e.ctrlKey;
		// macOS sends no keyup for a key released while Command is held, so the desktop
		// would see it held until Command goes up and auto-repeat it (Command+V held for
		// a second pastes over and over). Send such keys as taps instead; the browser's
		// own repeats, which stop when the key is released, become further taps.
		const tapOnly =
			isMac &&
			e.metaKey &&
			!/^(Shift|Control|Alt|Meta|OS|CapsLock)/.test(e.code);
		const isV = pos ? e.code === 'KeyV' : shortcutKey(e).toLowerCase() === 'v';
		if (accel && !e.altKey && isV && !e.repeat) {
			// Let the browser deliver a paste event to the hidden textarea first, so the
			// remote clipboard holds the local contents before the shortcut lands.
			pendingPaste = {
				code: e.code,
				ks,
				pos,
				tap: tapOnly,
				timer: setTimeout(flushPaste, 150),
			};
			return;
		}
		// While composing, leave the event to the client's IME (its text is
		// discarded above); the hidden textarea must not take the key as text.
		if (!e.isComposing) e.preventDefault();
		if (tapOnly) {
			if (pos) tapPos(e.code);
			else tap(ks);
			return;
		}
		if (mappedKs !== undefined) {
			// A mapped key sends exactly one down/up pair: no autorepeat is
			// forwarded (a mapped Caps Lock must not toggle anything twice).
			// keyup releases by the stored keysym, so the target goes up even
			// if the mapping changes while the key is held.
			if (e.repeat) return;
			press(e.code, mappedKs);
			return;
		}
		if (pos) {
			if (e.repeat && downPos.has(e.code)) {
				send(cmd.posKey(e.code, true));
				return;
			}
			pressPos(e.code);
			return;
		}
		const held = down.get(e.code);
		// Lock keys toggle per press; an autorepeat must not toggle them back.
		if (
			e.repeat &&
			held !== undefined &&
			!/^(CapsLock|NumLock|ScrollLock)$/.test(e.code)
		) {
			send(cmd.key(held, true));
			return;
		}
		if (e.repeat && held !== undefined) return;
		press(e.code, ks);
	}
	function onKeyUp(e: KeyboardEvent) {
		e.preventDefault();
		if (pendingPaste && pendingPaste.code === e.code) flushPaste();
		release(e.code);
		// macOS swallows keyups of keys released while Cmd is held.
		if (isMac && (e.code === 'MetaLeft' || e.code === 'MetaRight')) {
			for (const code of [...down.keys(), ...downPos])
				if (!/^(Shift|Control|Alt|Meta)/.test(code)) release(code);
		}
	}
	for (const target of [kbd, surface]) {
		target.addEventListener('keydown', onKeyDown);
		target.addEventListener('keyup', onKeyUp);
	}

	// Listen on window, not kbd: WebKit dispatches paste to the node holding the DOM
	// selection rather than the focused element, and after the window regains focus
	// that can be the canvas while kbd has focus. A kbd-only listener then misses the
	// paste and the shortcut pastes the stale remote clipboard.
	window.addEventListener('paste', (e) => {
		const t = e.target;
		if (
			t !== kbd &&
			(t instanceof HTMLInputElement ||
				t instanceof HTMLTextAreaElement ||
				(t instanceof HTMLElement && t.isContentEditable))
		)
			return;
		e.preventDefault();
		const dt = e.clipboardData;
		const text = dt?.getData('text/plain');
		if (text) {
			clipboard.noteLocal(text);
			send(cmd.clipboard(text));
			flushPaste();
			return;
		}
		const file = dt
			? [...dt.items]
					.find((i) => i.kind === 'file' && i.type.startsWith('image/'))
					?.getAsFile()
			: null;
		if (!file) {
			flushPaste();
			return;
		}
		// Hold the paste shortcut until the image is on the remote clipboard.
		if (pendingPaste) {
			clearTimeout(pendingPaste.timer);
			pendingPaste.timer = setTimeout(flushPaste, 3000);
		}
		toPng(file)
			.then((png) => app.sendBin(Bin.ClipImageUp, new Uint8Array(png)))
			.catch((err) => console.warn('[voxl] image paste failed', err))
			.finally(flushPaste);
	});

	// Text that arrives without usable keydowns (IME, dead-key composition, mobile
	// keyboards, insertText) is typed as individual keysyms.
	function typeText(text: string) {
		for (const ch of text)
			tap(ch === '\n' ? XK_RETURN : charKeysym(ch.codePointAt(0)!));
	}
	kbd.addEventListener('compositionend', (e) => {
		// Host-IME mode: a physical composition was already forwarded by position,
		// so its finished text must not also be typed. Soft keyboards (no physical
		// keydowns) keep the text path.
		if (!(app.hostIme && physicalComp) && e.data) typeText(e.data);
		physicalComp = false;
		kbd.value = '';
	});
	kbd.addEventListener('input', (e) => {
		const ie = e as InputEvent;
		if (ie.isComposing) return;
		// On-screen keyboards often deliver text and edits only as input events.
		if (ie.inputType === 'insertText' && ie.data) typeText(ie.data);
		else if (ie.inputType === 'deleteContentBackward') tap(XK_BACKSPACE);
		else if (ie.inputType === 'deleteContentForward') tap(XK_DELETE);
		else if (
			ie.inputType === 'insertLineBreak' ||
			ie.inputType === 'insertParagraph'
		)
			tap(XK_RETURN);
		kbd.value = '';
	});
	window.addEventListener('blur', releaseAll);
	// A finger on the desktop must not raise the on-screen keyboard: only the toolbar's
	// keyboard button does (it sets kbd.dataset.soft). Mice and pens still focus it.
	let lastTouch = false;
	surface.addEventListener(
		'pointerdown',
		(e) => {
			lastTouch = e.pointerType === 'touch';
		},
		{ capture: true }
	);
	surface.addEventListener('focus', () => {
		if (lastTouch && !kbd.dataset.soft) return;
		kbd.focus({ preventScroll: true });
	});
	if (!app.inIframe) kbd.focus({ preventScroll: true });

	return { releaseAll };
}
