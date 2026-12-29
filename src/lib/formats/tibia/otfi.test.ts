import { test, expect } from 'bun:test';

import { mergeOtfi } from './otfi';

const VALUES = { extended: 'true', 'sprites-file': 'a.spr' };

test('a new file lists every value', () => {
	expect(mergeOtfi('', VALUES)).toBe('DatSpr\n  extended: true\n  sprites-file: a.spr\n');
});

test('an existing file keeps the lines the editor does not know', () => {
	const existing = 'DatSpr\r\n    extended: false\r\n    metadata-controller: custom\r\n    sprite-size: 64\r\n';
	expect(mergeOtfi(existing, VALUES)).toBe(
		'DatSpr\r\n    sprites-file: a.spr\r\n    extended: true\r\n    metadata-controller: custom\r\n    sprite-size: 64\r\n'
	);
});
