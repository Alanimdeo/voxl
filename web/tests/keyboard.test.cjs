// Keyboard mapping tests: modifier swap/literal modes and host-IME positional
// sending, driven through the real setupKeyboard with synthetic events.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const listenerTarget = () => ({
	listeners: {},
	value: '',
	dataset: {},
	focus() {},
	addEventListener(name, fn) {
		this.listeners[name] = fn;
	},
});

function loadTs(file, sandbox = {}) {
	const module = { exports: {} };
	const source = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
		compilerOptions: {
			module: ts.ModuleKind.CommonJS,
			target: ts.ScriptTarget.ES2022,
		},
	}).outputText;
	vm.runInNewContext('(function(require,module,exports){' + source + '\n})', {
		setTimeout,
		clearTimeout,
		console,
		...sandbox,
	})(
		(name) => loadTs(path.resolve(path.dirname(file), name + '.ts'), sandbox),
		module,
		module.exports
	);
	return module.exports;
}

function fixture({
	isMac = false,
	remoteMac = false,
	literalMods = false,
	hostIme = false,
	keymap = {},
} = {}) {
	const kbd = listenerTarget(),
		surface = listenerTarget(),
		window = listenerTarget();
	const sent = [];
	const app = {
		kbd,
		surface,
		isMac,
		remoteMac,
		literalMods,
		hostIme,
		keymap,
		inIframe: true,
		send: (value) => sent.push(value),
	};
	const load = (file) => loadTs(file, { window });
	const keyboard = load(
		path.resolve(__dirname, '../src/client/keyboard.ts')
	).setupKeyboard(app, { noteLocal() {} }, () => {});
	function event(type, code, key, flags = {}) {
		kbd.listeners[type]({
			code,
			key,
			ctrlKey: false,
			metaKey: false,
			shiftKey: false,
			altKey: false,
			isComposing: false,
			repeat: false,
			getModifierState: (name) => name === 'AltGraph' && !!flags.altGraph,
			preventDefault() {},
			...flags,
		});
	}
	return { sent, event, keyboard, kbd, window, app };
}
const key = (ks, down) => `k,${ks},${down ? 1 : 0}`;
const pos = (code, down) => `p,${code},${down ? 1 : 0}`;
const CONTROL_L = 0xffe3,
	CONTROL_R = 0xffe4,
	SUPER_L = 0xffeb;

test('swap mode (default): Windows Ctrl is Mac Command, Win is Control', () => {
	const f = fixture({ isMac: false, remoteMac: true });
	f.event('keydown', 'ControlLeft', 'Control', { ctrlKey: true });
	f.event('keydown', 'MetaLeft', 'Meta', { metaKey: true });
	assert.deepEqual(f.sent, [key(SUPER_L, true), key(CONTROL_L, true)]);
});

test('swap mode: Mac Command is Control on Linux, Command on a Mac desktop', () => {
	const linux = fixture({ isMac: true, remoteMac: false });
	linux.event('keydown', 'MetaRight', 'Meta', { metaKey: true });
	assert.deepEqual(linux.sent, [key(CONTROL_R, true)]);
	const mac = fixture({ isMac: true, remoteMac: true });
	mac.event('keydown', 'MetaLeft', 'Meta', { metaKey: true });
	assert.deepEqual(mac.sent, [key(SUPER_L, true)]);
});

test('literal mode: Ctrl and Meta/Super keep their own names everywhere', () => {
	const win = fixture({ isMac: false, remoteMac: true, literalMods: true });
	win.event('keydown', 'ControlRight', 'Control', { ctrlKey: true });
	win.event('keydown', 'MetaLeft', 'Meta', { metaKey: true });
	assert.deepEqual(win.sent, [key(CONTROL_R, true), key(SUPER_L, true)]);
	const macLinux = fixture({
		isMac: true,
		remoteMac: false,
		literalMods: true,
	});
	macLinux.event('keydown', 'MetaLeft', 'Meta', { metaKey: true });
	assert.deepEqual(macLinux.sent, [key(SUPER_L, true)]);
});

test('client IME mode (default): composition text is typed to the desktop', () => {
	const f = fixture();
	f.event('keydown', 'KeyG', 'Process', { isComposing: true });
	assert.deepEqual(f.sent, []);
	f.kbd.listeners.compositionend({ data: '한' });
	const ks = 0x01000000 + '한'.codePointAt(0);
	assert.deepEqual(f.sent, [key(ks, true), key(ks, false)]);
});

test('host IME mode: composing keydowns go by position, finished text is dropped', () => {
	const f = fixture({ hostIme: true });
	f.event('keydown', 'KeyG', 'Process', { isComposing: true });
	f.event('keyup', 'KeyG', 'Process', { isComposing: true });
	assert.deepEqual(f.sent, [pos('KeyG', true), pos('KeyG', false)]);
	f.kbd.listeners.compositionend({ data: 'ㅎ' });
	assert.deepEqual(f.sent, [pos('KeyG', true), pos('KeyG', false)]);
});

test('host IME mode: plain letters go by position, named keys keep keysyms', () => {
	const f = fixture({ hostIme: true });
	f.event('keydown', 'KeyA', 'a');
	f.event('keydown', 'Backspace', 'Backspace');
	assert.deepEqual(f.sent, [pos('KeyA', true), key(0xff08, true)]);
});

test('host IME mode: soft-keyboard composition still sends text', () => {
	const f = fixture({ hostIme: true });
	// No physical keydown precedes this composition (touch IME).
	f.kbd.listeners.compositionend({ data: '한' });
	const ks = 0x01000000 + '한'.codePointAt(0);
	assert.deepEqual(f.sent, [key(ks, true), key(ks, false)]);
});

test('host IME + literal: Meta+V waits for the browser paste, then sends KeyV by position', () => {
	const f = fixture({
		isMac: false,
		remoteMac: true,
		literalMods: true,
		hostIme: true,
	});
	f.event('keydown', 'MetaLeft', 'Meta', { metaKey: true });
	f.event('keydown', 'KeyV', 'v', { metaKey: true });
	// Held back so the browser's paste event can sync the clipboard first.
	assert.deepEqual(f.sent, [key(SUPER_L, true)]);
	f.event('keyup', 'KeyV', 'v', { metaKey: true });
	assert.deepEqual(f.sent, [
		key(SUPER_L, true),
		pos('KeyV', true),
		pos('KeyV', false),
	]);
});

test('Caps Lock autorepeat does not re-toggle', () => {
	const f = fixture();
	f.event('keydown', 'CapsLock', 'CapsLock');
	f.event('keydown', 'CapsLock', 'CapsLock', { repeat: true });
	f.event('keyup', 'CapsLock', 'CapsLock');
	assert.deepEqual(f.sent, [key(0xffe5, true), key(0xffe5, false)]);
});

test('releaseAll clears positional keys too', () => {
	const f = fixture({ hostIme: true });
	f.event('keydown', 'KeyG', 'g');
	f.keyboard.releaseAll();
	f.event('keyup', 'KeyG', 'g');
	assert.deepEqual(f.sent, [pos('KeyG', true), 'r']);
});

const F19 = 0xffbd + 19; // 65488, the keysym the Mac host maps to virtual keycode 80

test('Caps Lock -> F19 mapping: exactly one F19 down/up pair, repeat dropped', () => {
	const f = fixture({ keymap: { CapsLock: 'F19' } });
	f.event('keydown', 'CapsLock', 'CapsLock');
	f.event('keydown', 'CapsLock', 'CapsLock', { repeat: true });
	f.event('keydown', 'CapsLock', 'CapsLock', { repeat: true });
	f.event('keyup', 'CapsLock', 'CapsLock');
	assert.deepEqual(f.sent, [key(F19, true), key(F19, false)]);
});

test('Caps Lock -> F19: no Caps_Lock keysym is ever sent', () => {
	const f = fixture({ hostIme: true, keymap: { CapsLock: 'F19' } });
	f.event('keydown', 'CapsLock', 'CapsLock');
	f.event('keyup', 'CapsLock', 'CapsLock');
	assert.equal(f.sent.includes(key(0xffe5, true)), false);
	assert.equal(f.sent.includes(key(0xffe5, false)), false);
	assert.deepEqual(f.sent, [key(F19, true), key(F19, false)]);
});

test('mapping is bypassed while Ctrl/Alt/Meta is held (conservative pass-through)', () => {
	for (const flags of [
		{ ctrlKey: true },
		{ altKey: true },
		{ metaKey: true },
	]) {
		const f = fixture({ keymap: { CapsLock: 'F19' } });
		f.event('keydown', 'CapsLock', 'CapsLock', flags);
		f.event('keyup', 'CapsLock', 'CapsLock', flags);
		assert.deepEqual(f.sent, [key(0xffe5, true), key(0xffe5, false)]);
	}
});

test('mapping wins over host-IME positional sending', () => {
	const f = fixture({ hostIme: true, keymap: { KeyH: 'F19' } });
	f.event('keydown', 'KeyH', 'h');
	f.event('keydown', 'KeyH', 'h', { repeat: true });
	f.event('keyup', 'KeyH', 'h');
	assert.deepEqual(f.sent, [key(F19, true), key(F19, false)]);
});

test('mapping is bypassed during IME composition (position still forwarded)', () => {
	const f = fixture({ hostIme: true, keymap: { KeyH: 'F19' } });
	f.event('keydown', 'KeyH', 'Process', { isComposing: true });
	f.event('keyup', 'KeyH', 'Process', { isComposing: true });
	assert.deepEqual(f.sent, [pos('KeyH', true), pos('KeyH', false)]);
});

test('mapping applies one step only (no chaining through the target)', () => {
	const f = fixture({ keymap: { CapsLock: 'F19', F19: 'Escape' } });
	f.event('keydown', 'CapsLock', 'CapsLock');
	f.event('keyup', 'CapsLock', 'CapsLock');
	f.event('keydown', 'F19', 'F19');
	f.event('keyup', 'F19', 'F19');
	assert.deepEqual(f.sent, [
		key(F19, true),
		key(F19, false),
		key(0xff1b, true),
		key(0xff1b, false),
	]);
});

test('a mapped key held down sends no autorepeat at all', () => {
	const f = fixture({ keymap: { KeyA: 'Escape' } });
	f.event('keydown', 'KeyA', 'a');
	f.event('keydown', 'KeyA', 'a', { repeat: true });
	f.event('keyup', 'KeyA', 'a');
	assert.deepEqual(f.sent, [key(0xff1b, true), key(0xff1b, false)]);
});

test('keyup releases the mapped target even if the mapping was removed while held', () => {
	const f = fixture({ keymap: { CapsLock: 'F19' } });
	f.event('keydown', 'CapsLock', 'CapsLock');
	delete f.app.keymap.CapsLock;
	f.event('keyup', 'CapsLock', 'CapsLock');
	assert.deepEqual(f.sent, [key(F19, true), key(F19, false)]);
});

// ---- keymap.ts pure logic ----

const keymapModule = () =>
	loadTs(path.resolve(__dirname, '../src/client/keymap.ts'));

// Objects from the vm realm fail deepStrictEqual's prototype check; spread
// them into this realm's plain objects first.
const plain = (o) => ({ ...o });

test('targetKeysym covers Escape and F1-F24 only', () => {
	const km = keymapModule();
	assert.equal(km.targetKeysym('Escape'), 0xff1b);
	assert.equal(km.targetKeysym('F1'), 0xffbe);
	assert.equal(km.targetKeysym('F19'), 65488);
	assert.equal(km.targetKeysym('F24'), 0xffd5);
	assert.equal(km.targetKeysym('F25'), undefined);
	assert.equal(km.targetKeysym('KeyA'), undefined);
});

test('parseKeymap sanitizes stored JSON (self-maps, modifiers, bad targets dropped)', () => {
	const km = keymapModule();
	assert.deepEqual(plain(km.parseKeymap(null)), {});
	assert.deepEqual(plain(km.parseKeymap('not json')), {});
	assert.deepEqual(plain(km.parseKeymap('[1,2]')), {});
	assert.deepEqual(
		plain(
			km.parseKeymap(
				JSON.stringify({
					CapsLock: 'F19',
					F19: 'F19',
					ControlLeft: 'F13',
					KeyA: 'F25',
					KeyB: 42,
				})
			)
		),
		{ CapsLock: 'F19' }
	);
});

test('resolveMapping: one step, modifier and composing bypass', () => {
	const km = keymapModule();
	const map = { CapsLock: 'F19', F19: 'Escape' };
	assert.equal(km.resolveMapping(map, 'CapsLock'), 'F19');
	assert.equal(km.resolveMapping(map, 'F19'), 'Escape');
	assert.equal(
		km.resolveMapping(map, 'CapsLock', { ctrlKey: true }),
		undefined
	);
	assert.equal(km.resolveMapping(map, 'CapsLock', { altKey: true }), undefined);
	assert.equal(
		km.resolveMapping(map, 'CapsLock', { metaKey: true }),
		undefined
	);
	assert.equal(
		km.resolveMapping(map, 'CapsLock', { isComposing: true }),
		undefined
	);
	assert.equal(km.resolveMapping(map, 'KeyZ'), undefined);
	assert.equal(km.resolveMapping({ CapsLock: 'F25' }, 'CapsLock'), undefined);
});

test('validateMapping rejects duplicates, self-maps, modifiers and missing source', () => {
	const km = keymapModule();
	assert.equal(km.validateMapping({}, null, 'F19') !== null, true);
	assert.equal(km.validateMapping({}, 'CapsLock', 'F19'), null);
	assert.equal(
		km.validateMapping({ CapsLock: 'F13' }, 'CapsLock', 'F19') !== null,
		true
	);
	assert.equal(km.validateMapping({}, 'F19', 'F19') !== null, true);
	assert.equal(km.validateMapping({}, 'ControlLeft', 'F19') !== null, true);
	assert.equal(km.validateMapping({}, 'ShiftLeft', 'Escape') !== null, true);
	assert.equal(km.validateMapping({}, 'CapsLock', 'F25') !== null, true);
});

test('codeLabel names the common codes', () => {
	const km = keymapModule();
	assert.equal(km.codeLabel('CapsLock'), 'Caps Lock');
	assert.equal(km.codeLabel('Escape'), 'Esc');
	assert.equal(km.codeLabel('KeyA'), 'A');
	assert.equal(km.codeLabel('Digit1'), '1');
	assert.equal(km.codeLabel('F19'), 'F19');
});

test('keymap persists to localStorage and loads back sanitized', () => {
	const store = new Map();
	const fakeStorage = {
		getItem: (k) => (store.has(k) ? store.get(k) : null),
		setItem: (k, v) => store.set(k, String(v)),
		removeItem: (k) => store.delete(k),
	};
	const km = loadTs(path.resolve(__dirname, '../src/client/keymap.ts'), {
		localStorage: fakeStorage,
	});
	km.saveKeymap({ CapsLock: 'F19' });
	assert.equal(
		store.get(km.KEYMAP_STORAGE_KEY),
		JSON.stringify({ CapsLock: 'F19' })
	);
	assert.deepEqual({ ...km.loadKeymap() }, { CapsLock: 'F19' });
	km.saveKeymap({});
	assert.equal(store.has(km.KEYMAP_STORAGE_KEY), false);
	assert.deepEqual({ ...km.loadKeymap() }, {});
});
