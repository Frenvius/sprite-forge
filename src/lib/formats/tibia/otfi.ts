const ROOT = 'DatSpr';

const keyOf = (line: string): null | string => {
	const separator = line.indexOf(':');
	return separator > 0 ? line.slice(0, separator).trim() : null;
};

export const mergeOtfi = (existing: string, values: Record<string, string>): string => {
	const lineBreak = existing.includes('\r\n') ? '\r\n' : '\n';
	const lines = existing.split(/\r?\n/);
	const rootAt = lines.findIndex((line) => line.trim() === ROOT);
	if (rootAt < 0) {
		return [ROOT, ...Object.entries(values).map(([key, value]) => `  ${key}: ${value}`), ''].join('\n');
	}

	const present = new Set(lines.map(keyOf));
	const updated = lines.map((line) => {
		const key = keyOf(line);
		return key !== null && key in values ? `${line.slice(0, line.indexOf(':'))}: ${values[key]}` : line;
	});
	const indent = lines[rootAt + 1]?.match(/^\s+/)?.[0] ?? '  ';
	const missing = Object.entries(values)
		.filter(([key]) => !present.has(key))
		.map(([key, value]) => `${indent}${key}: ${value}`);
	updated.splice(rootAt + 1, 0, ...missing);
	return updated.join(lineBreak);
};
