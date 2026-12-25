// Key remapping panel (the toolbar's keymap button): capture a physical key,
// pick target (Escape, F1–F24), save/delete/reset. Mappings live on the App
// (loaded from localStorage in main.ts) and sending is in keyboard.ts; this
// module only edits the table and persists it.
import type { App } from './app';
import { el } from './app';
import {
	CAPS_TO_F19,
	TARGET_KEYS,
	codeLabel,
	isModifierCode,
	saveKeymap,
	validateMapping,
} from './keymap';

export function setupKeymap(app: App, onResetKeys: () => void): void {
	const btn = el<HTMLButtonElement>('keymap-btn');
	const panel = el('keymap');
	const closeBtn = el<HTMLButtonElement>('keymap-close');
	const captureBtn = el<HTMLButtonElement>('keymap-capture');
	const sourceEl = el('keymap-source');
	const captureLabel = captureBtn.querySelector('span')!;
	const targetSel = el<HTMLSelectElement>('keymap-target');
	const saveBtn = el<HTMLButtonElement>('keymap-save');
	const cancelBtn = el<HTMLButtonElement>('keymap-cancel');
	const errorEl = el('keymap-error');
	const listEl = el('keymap-list');
	const emptyEl = el('keymap-empty');
	const resetBtn = el<HTMLButtonElement>('keymap-reset');
	const presetBtn = el<HTMLButtonElement>('keymap-preset');

	for (const target of TARGET_KEYS) {
		const option = document.createElement('option');
		option.value = target;
		option.textContent = target === 'Escape' ? 'Esc' : target;
		targetSel.append(option);
	}
	targetSel.value = 'F19';

	let capturing = false;
	let swallowUp: string | null = null;
	let source: string | null = null;

	function showError(message: string) {
		errorEl.textContent = message;
		errorEl.hidden = !message;
	}

	function applyButton() {
		const any = Object.keys(app.keymap).length > 0;
		btn.classList.toggle('on', any);
		btn.setAttribute('aria-pressed', String(any));
		btn.title = any
			? 'Key mappings (active — click to edit)'
			: 'Key mappings (none — click to remap a key)';
	}

	function renderList() {
		const entries = Object.entries(app.keymap);
		entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
		emptyEl.hidden = entries.length > 0;
		listEl.replaceChildren(
			...entries.map(([from, to]) => {
				const row = document.createElement('div');
				row.className = 'km-row';
				const label = document.createElement('span');
				label.className = 'km-label';
				label.textContent = `${codeLabel(from)} → ${codeLabel(to)}`;
				const del = document.createElement('button');
				del.className = 'btn';
				del.type = 'button';
				del.title = `Delete mapping ${codeLabel(from)} → ${codeLabel(to)}`;
				del.setAttribute('aria-label', del.title);
				const delText = document.createElement('span');
				delText.textContent = 'Delete';
				del.append(delText);
				del.addEventListener('click', () => {
					delete app.keymap[from];
					commit();
				});
				row.append(label, del);
				return row;
			})
		);
		applyButton();
	}

	// Persist, repaint, and drop any held keys so a key held under the old
	// mapping can't stick on the desktop.
	function commit() {
		saveKeymap(app.keymap);
		renderList();
		onResetKeys();
	}

	function showSource() {
		sourceEl.textContent = source ? codeLabel(source) : '—';
		captureLabel.textContent = capturing
			? 'Press a key… (Esc cancels)'
			: 'Press a key';
		captureBtn.classList.toggle('on', capturing);
	}

	function stopCapture() {
		capturing = false;
		showSource();
	}

	// While capturing, the next keydown names the source. Capture phase on
	// window, so the key never reaches the keyboard handler or the desktop.
	window.addEventListener(
		'keydown',
		(e) => {
			if (!capturing) return;
			e.preventDefault();
			e.stopPropagation();
			if (e.code === 'Escape') {
				stopCapture();
				return;
			}
			if (isModifierCode(e.code)) {
				showError(
					`${codeLabel(e.code)} is a modifier and can't be remapped — press a non-modifier key (Esc cancels).`
				);
				return;
			}
			source = e.code;
			swallowUp = e.code;
			capturing = false;
			showError('');
			showSource();
		},
		{ capture: true }
	);
	// A captured Space/Enter must not re-trigger the focused capture button.
	window.addEventListener(
		'keyup',
		(e) => {
			if (capturing || swallowUp === e.code) {
				e.preventDefault();
				e.stopPropagation();
				if (swallowUp === e.code) swallowUp = null;
			}
		},
		{ capture: true }
	);

	captureBtn.addEventListener('click', () => {
		capturing = true;
		source = null;
		showError('');
		showSource();
		captureBtn.focus({ preventScroll: true });
	});
	cancelBtn.addEventListener('click', () => {
		source = null;
		capturing = false;
		showError('');
		showSource();
	});
	saveBtn.addEventListener('click', () => {
		const target = targetSel.value;
		const err = validateMapping(app.keymap, source, target);
		if (err || !source) {
			showError(err ?? 'Press a key first.');
			return;
		}
		app.keymap[source] = target;
		source = null;
		showError('');
		showSource();
		commit();
	});
	presetBtn.addEventListener('click', () => {
		if (app.keymap[CAPS_TO_F19.source] !== undefined) {
			showError(
				`Caps Lock already maps to ${codeLabel(app.keymap[CAPS_TO_F19.source])} — delete it first to change it.`
			);
			return;
		}
		app.keymap[CAPS_TO_F19.source] = CAPS_TO_F19.target;
		showError('');
		commit();
	});
	resetBtn.addEventListener('click', () => {
		if (Object.keys(app.keymap).length === 0) return;
		app.keymap = {};
		commit();
	});

	function setOpen(open: boolean) {
		panel.classList.toggle('open', open);
		btn.setAttribute('aria-expanded', String(open));
		if (open) {
			renderList();
			onResetKeys();
		} else {
			stopCapture();
		}
	}
	const isOpen = () => panel.classList.contains('open');
	btn.addEventListener('click', () => setOpen(!isOpen()));
	closeBtn.addEventListener('click', () => setOpen(false));
	// Esc closes the panel unless the remote screen has focus (then it goes to
	// the desktop), like the files panel.
	document.addEventListener('keydown', (e) => {
		if (
			e.key === 'Escape' &&
			isOpen() &&
			e.target !== app.kbd &&
			e.target !== app.surface &&
			!capturing
		)
			setOpen(false);
	});
	// Sending is pointless for a read-only viewer; the toolbar button is hidden
	// by CSS then, but close an open panel if the role changes under it.
	applyButton();
	renderList();
	showSource();
}
