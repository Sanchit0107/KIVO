/**
 * Converts raw terminal output captured via VS Code shell integration into
 * readable plain text with consistent `\n` line endings.
 */

// OSC sequences (e.g., VS Code shell integration ESC ] 633;... BEL,
// window titles ESC ] 0;... ST, hyperlinks ESC ] 8;... BEL/ST).
const OSC_SEQUENCE_PATTERN = /(?:\x1b\]|\x9d)[\s\S]*?(?:\x07|\x1b\\|\x9c)/g;

// Unterminated trailing OSC sequence, bounded to the current line so
// multiline output (such as tracebacks) cannot be swallowed.
const UNTERMINATED_OSC_PATTERN = /(?:\x1b\]|\x9d)[^\x07\x1b\x9c\n]*$/;

// DCS, SOS, PM, and APC string sequences terminated by ST (ESC \ or C1 ST).
const STRING_SEQUENCE_PATTERN = /(?:\x1b[PX^_]|[\x90\x98\x9e\x9f])[\s\S]*?(?:\x1b\\|\x9c)/g;

// ECMA-48 CSI sequences (SGR colors/formatting, cursor movement, erase codes,
// private mode toggles, etc.).
const CSI_SEQUENCE_PATTERN = /(?:\x1b\[|\x9b)[\x30-\x3f]*[\x20-\x2f]*[\x40-\x7e]/g;

// Unterminated trailing CSI sequence at the end of a truncated stream.
const UNTERMINATED_CSI_PATTERN = /(?:\x1b\[|\x9b)[\x30-\x3f]*[\x20-\x2f]*$/;

// Charset designation sequences (e.g., ESC ( B) and standard two-byte
// escape sequences (e.g., ESC =, ESC >, ESC 7, ESC 8, ESC M).
const ESC_SINGLE_SEQUENCE_PATTERN = /\x1b(?:[()*+\-./][ -~]|[\x30-\x7e])/g;

// Remaining C0/C1 control bytes (including stray ESC and BEL), preserving
// tab (\x09), LF (\x0a), and CR (\x0d) for newline and progress handling.
const CONTROL_CHAR_PATTERN = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g;

function stripControlSequences(input: string): string {
	return input
		.replace(OSC_SEQUENCE_PATTERN, '')
		.replace(STRING_SEQUENCE_PATTERN, '')
		.replace(CSI_SEQUENCE_PATTERN, '')
		.replace(UNTERMINATED_OSC_PATTERN, '')
		.replace(UNTERMINATED_CSI_PATTERN, '')
		.replace(ESC_SINGLE_SEQUENCE_PATTERN, '')
		.replace(CONTROL_CHAR_PATTERN, '');
}

/**
 * Collapses carriage-return (`\r`) progress rewrites within a single
 * `\n`-delimited line by retaining the last meaningful rewritten value.
 */
function collapseCarriageReturns(line: string): string {
	if (!line.includes('\r')) {
		return line;
	}

	const segments = line.split('\r');
	for (let i = segments.length - 1; i >= 0; i--) {
		const segment = segments[i];
		if (segment.trim().length > 0) {
			return segment.trimEnd();
		}
	}

	return '';
}

export const MAX_OUTPUT_LENGTH = 12_000;
export const TRUNCATION_MARKER = '\n\n... [output truncated] ...\n\n';

const HEAD_LENGTH = 2_000;
const TAIL_LENGTH = MAX_OUTPUT_LENGTH - TRUNCATION_MARKER.length - HEAD_LENGTH;

function isHighSurrogate(codeUnit: number): boolean {
	return codeUnit >= 0xd800 && codeUnit <= 0xdbff;
}

function isLowSurrogate(codeUnit: number): boolean {
	return codeUnit >= 0xdc00 && codeUnit <= 0xdfff;
}

/**
 * Truncates cleaned terminal output so it never exceeds `MAX_OUTPUT_LENGTH`
 * (12,000 characters, including the truncation marker). Preserves a short head
 * for initial context and a longer tail for the final error and stack trace,
 * without splitting UTF-16 surrogate pairs.
 */
export function truncateTerminalOutput(output: string): string {
	if (output.length <= MAX_OUTPUT_LENGTH) {
		return output;
	}

	let headEnd = HEAD_LENGTH;
	if (
		headEnd > 0 &&
		headEnd < output.length &&
		isHighSurrogate(output.charCodeAt(headEnd - 1)) &&
		isLowSurrogate(output.charCodeAt(headEnd))
	) {
		headEnd--;
	}

	let tailStart = output.length - TAIL_LENGTH;
	if (
		tailStart > 0 &&
		tailStart < output.length &&
		isLowSurrogate(output.charCodeAt(tailStart)) &&
		isHighSurrogate(output.charCodeAt(tailStart - 1))
	) {
		tailStart++;
	}

	return `${output.slice(0, headEnd)}${TRUNCATION_MARKER}${output.slice(tailStart)}`;
}

/**
 * Cleans raw terminal output into readable plain text:
 * - Removes OSC (including VS Code `633` markers), DCS/SOS/PM/APC, CSI/ANSI,
 *   and stray terminal control escape bytes.
 * - Normalizes CRLF (`\r\n`) to LF (`\n`).
 * - Collapses same-line `\r` progress rewrites to their final meaningful text.
 * - Preserves stack-trace lines, blank separator lines, and indentation.
 */
export function cleanTerminalOutput(rawOutput: string): string {
	if (rawOutput.length === 0) {
		return '';
	}

	const withoutEscapes = stripControlSequences(rawOutput);
	const normalized = withoutEscapes.replace(/\r\n/g, '\n');
	const lines = normalized.split('\n').map(collapseCarriageReturns);
	const cleaned = lines.join('\n').replace(/^\n+|\n+$/g, '');

	if (cleaned.trim().length === 0) {
		return '';
	}

	return cleaned;
}
