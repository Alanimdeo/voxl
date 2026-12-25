// Per-device key remapping: a physical key (KeyboardEvent.code) is sent as
// another key's X keysym instead. Stored in localStorage (per origin), so it
// survives reloads and never leaves this browser profile. Default is empty.

/** localStorage key holding the JSON-encoded mapping table. */
export const KEYMAP_STORAGE_KEY = 'voxl-keymap';

/** Source KeyboardEvent.code -> target key name (see TARGET_KEYS). */
export type KeyMap = Record<string, string>;

/** Keys a source key can be remapped to: Escape and F1–F24. */
export const TARGET_KEYS: readonly string[] = [
	'Escape',
	...Array.from({ length: 24 }, (_, i) => 'F' + (i + 1)),
];

/** X keysym of a target key (Escape 0xff1b; F1–F24 are 0xffbd + n). */
export function targetKeysym(target: string): number | undefined {
	if (target === 'Escape') return 0xff1b;
	const n = /^F(\d{1,2})$/.exec(target)?.[1];
	const num = n === undefined ? NaN : Number(n);
	return num >= 1 && num <= 24 ? 0xffbd + num : undefined;
}

/** True for Shift/Control/Alt/Meta/OS positions, which can't be remapped. */
export function isModifierCode(code: string): boolean {
	return /^(Shift|Control|Alt|Meta|OS)(Left|Right)?$/.test(code);
}

const CODE_SHAPE = /^[A-Za-z][A-Za-z0-9]*$/;

/** Drop anything that isn't a usable source -> target entry. */
export function sanitizeKeymap(raw: unknown): KeyMap {
	const out: KeyMap = {};
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
	for (const [source, target] of Object.entries(raw)) {
		if (typeof target !== 'string') continue;
		if (!CODE_SHAPE.test(source) || isModifierCode(source)) continue;
		if (!TARGET_KEYS.includes(target) || target === source) continue;
		out[source] = target;
	}
	return out;
}

export function parseKeymap(json: string | null): KeyMap {
	if (!json) return {};
	try {
		return sanitizeKeymap(JSON.parse(json));
	} catch {
		return {};
	}
}

export function loadKeymap(): KeyMap {
	try {
		return parseKeymap(localStorage.getItem(KEYMAP_STORAGE_KEY));
	} catch {
		return {};
	}
}

export function saveKeymap(map: KeyMap): void {
	try {
		if (Object.keys(map).length === 0)
			localStorage.removeItem(KEYMAP_STORAGE_KEY);
		else localStorage.setItem(KEYMAP_STORAGE_KEY, JSON.stringify(map));
	} catch {}
}

/**
 * The target a key press maps to, or undefined to send the key as itself.
 * One step only: the target is never looked up again, so A->B, B->C does not
 * chain. Conservative pass-through: while Ctrl, Alt or Meta is held (their
 * chords are shortcuts, e.g. the paste shortcut) and during IME composition
 * the key is sent unmapped.
 */
export function resolveMapping(
	map: KeyMap,
	code: string,
	mods: {
		ctrlKey?: boolean;
		altKey?: boolean;
		metaKey?: boolean;
		isComposing?: boolean;
	} = {}
): string | undefined {
	if (mods.ctrlKey || mods.altKey || mods.metaKey || mods.isComposing)
		return undefined;
	const target = map[code];
	return target !== undefined && TARGET_KEYS.includes(target)
		? target
		: undefined;
}

/**
 * Why this mapping can't be saved, or null when it can. A source key may be
 * mapped only once (delete the existing entry to change it), a key can't map
 * to itself, and modifier positions can't be sources.
 */
export function validateMapping(
	map: KeyMap,
	source: string | null,
	target: string
): string | null {
	if (!source) return 'Press a key first, then choose what it sends.';
	if (isModifierCode(source))
		return `${codeLabel(source)} can't be remapped; press a non-modifier key.`;
	if (!TARGET_KEYS.includes(target)) return 'Choose a target key.';
	if (source === target)
		return `${codeLabel(source)} already sends itself; pick a different target.`;
	const existing = map[source];
	if (existing !== undefined)
		return `${codeLabel(source)} already maps to ${codeLabel(existing)} — delete that mapping first.`;
	return null;
}

const CODE_LABELS: Record<string, string> = {
	CapsLock: 'Caps Lock',
	Escape: 'Esc',
	Space: 'Space',
	Backspace: 'Backspace',
	Tab: 'Tab',
	Enter: 'Enter',
	ArrowLeft: '←',
	ArrowUp: '↑',
	ArrowRight: '→',
	ArrowDown: '↓',
};

/** Friendly name for a KeyboardEvent.code (KeyA -> A, Digit1 -> 1). */
export function codeLabel(code: string): string {
	const named = CODE_LABELS[code];
	if (named !== undefined) return named;
	const key = /^Key([A-Z])$/.exec(code)?.[1];
	if (key) return key;
	const digit = /^Digit(\d)$/.exec(code)?.[1];
	if (digit) return digit;
	const pad = /^Numpad(.+)$/.exec(code)?.[1];
	if (pad) return 'Numpad ' + pad;
	return code;
}

/** The one-click preset for the common Caps Lock -> F19 (IME toggle) setup. */
export const CAPS_TO_F19 = { source: 'CapsLock', target: 'F19' } as const;
