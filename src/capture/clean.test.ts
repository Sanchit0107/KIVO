import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
	cleanTerminalOutput,
	MAX_OUTPUT_LENGTH,
	TRUNCATION_MARKER,
	truncateTerminalOutput,
} from './clean';

const FIXTURES_DIR = path.join(__dirname, '__fixtures__');
const CONTROL_BYTE_PATTERN = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/;

function loadFixture(filename: string): string {
	return fs.readFileSync(path.join(FIXTURES_DIR, filename), 'utf8');
}

function hasLoneSurrogate(value: string): boolean {
	for (let i = 0; i < value.length; i++) {
		const codeUnit = value.charCodeAt(i);
		if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
			const next = value.charCodeAt(i + 1);
			if (!(next >= 0xdc00 && next <= 0xdfff)) {
				return true;
			}
			i++;
		} else if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
			return true;
		}
	}
	return false;
}

describe('cleanTerminalOutput', () => {
	it('returns an empty string for empty, whitespace-only, or escape-only input', () => {
		expect(cleanTerminalOutput('')).toBe('');
		expect(cleanTerminalOutput('   \n\t\r\n  ')).toBe('');
		expect(cleanTerminalOutput('\x1b]633;C\x07\x1b[31m\x1b[0m\x1b]0;title\x1b\\')).toBe('');
	});

	it('removes ANSI SGR colors, formatting, cursor, and erase sequences', () => {
		const raw = '\x1b[1;31mERROR\x1b[0m: \x1b[38;2;255;100;0mfailed\x1b[39m\x1b[?25l\x1b[2K\x1b[?25h';
		expect(cleanTerminalOutput(raw)).toBe('ERROR: failed');
	});

	it('removes OSC window title, shell integration 633 markers, and hyperlink wrappers', () => {
		const raw = [
			'\x1b]633;C\x07',
			'\x1b]0;Window Title\x1b\\',
			'\x1b]2;Alt Title\x07',
			'See \x1b]8;;https://example.com\x07docs\x1b]8;;\x07 for details',
			'\x1b]633;D;0\x07',
		].join('');

		expect(cleanTerminalOutput(raw)).toBe('See docs for details');
	});

	it('removes DCS, charset, two-byte ESC, and unterminated trailing sequences safely', () => {
		const raw = 'line1\n\x1bP1$r0m\x1b\\\x1b(B\x1b=line2\x1b]99;unterminated';
		const cleaned = cleanTerminalOutput(raw);

		expect(cleaned).toBe('line1\nline2');
		expect(CONTROL_BYTE_PATTERN.test(cleaned)).toBe(false);
	});

	it('preserves earlier lines when an unterminated OSC appears at EOF', () => {
		const raw = 'Traceback (most recent call last):\nException: boom\n\x1b]633;incomplete';
		expect(cleanTerminalOutput(raw)).toBe('Traceback (most recent call last):\nException: boom');
	});

	it('removes unterminated trailing CSI sequences at EOF', () => {
		expect(cleanTerminalOutput('ok\x1b[31')).toBe('ok');
	});

	it('does not strip ordinary text that resembles escape sequences', () => {
		const raw = 'arr[0] = "ok"; ]633;not-an-escape; [31m literal';
		expect(cleanTerminalOutput(raw)).toBe(raw);
	});

	it('normalizes CRLF and LF line endings to LF without merging lines', () => {
		expect(cleanTerminalOutput('a\r\nb\nc\r\nd')).toBe('a\nb\nc\nd');
	});

	it('collapses same-line carriage-return progress rewrites to the final meaningful value', () => {
		const raw =
			'\x1b[32mDownloading 10%\x1b[0m\r\x1b[32mDownloading 20%\x1b[0m\r\x1b[32mDownloading 30%\x1b[0m\r\x1b[K\nDone\nNext error';
		expect(cleanTerminalOutput(raw)).toBe('Downloading 30%\nDone\nNext error');
		expect(cleanTerminalOutput('Working...\r   \r')).toBe('Working...');
		expect(cleanTerminalOutput('    indented 10%\r    indented 100%')).toBe('    indented 100%');
	});

	describe('Day 2 real terminal fixtures', () => {
		const fixtureExpectations = [
			{
				name: 'powershell-python-traceback.raw.txt',
				expected:
					"Traceback (most recent call last):\n  File \"<string>\", line 1, in <module>\n    raise Exception('KIVO test error')\nException: KIVO test error",
			},
			{
				name: 'git-bash-python-traceback.raw.txt',
				expected:
					"Traceback (most recent call last):\n  File \"<string>\", line 1, in <module>\n    raise Exception('KIVO test error')\nException: KIVO test error",
			},
			{
				name: 'powershell-node-exception.raw.txt',
				contains: [
					'[eval]:1',
					"throw new Error('KIVO test error')",
					'\n\nError: KIVO test error\n    at [eval]:1:7\n',
					'    at node:internal/main/eval_string:71:3',
					'Node.js v24.16.0',
				],
			},
			{
				name: 'git-bash-node-exception.raw.txt',
				contains: [
					'[eval]:1',
					"throw new Error('KIVO test error')",
					'\n\nError: KIVO test error\n    at [eval]:1:7\n',
					'    at node:internal/main/eval_string:71:3',
					'Node.js v24.16.0',
				],
			},
			{
				name: 'powershell-npm-e404.raw.txt',
				contains: [
					'npm error code E404',
					'npm error 404 Not Found - GET https://registry.npmjs.org/nosuchpkg-xyz - Not found',
					"npm error 404  The requested resource 'nosuchpkg-xyz@*' could not be found",
					'npm error A complete log of this run can be found in:',
				],
			},
			{
				name: 'git-bash-npm-e404.raw.txt',
				contains: [
					'npm error code E404',
					'npm error 404 Not Found - GET https://registry.npmjs.org/nosuchpkg-xyz - Not found',
					"npm error 404  The requested resource 'nosuchpkg-xyz@*' could not be found",
					'npm error A complete log of this run can be found in:',
				],
			},
			{
				name: 'powershell-http-server.raw.txt',
				expected:
					'Serving HTTP on :: port 8000 (http://[::]:8000/) ...\n\nKeyboard interrupt received, exiting.',
			},
			{
				name: 'git-bash-http-server.raw.txt',
				expected:
					'Serving HTTP on :: port 8000 (http://[::]:8000/) ...\n\nKeyboard interrupt received, exiting.',
			},
		];

		for (const fixture of fixtureExpectations) {
			it(`cleans ${fixture.name} with no remaining escape bytes or CR`, () => {
				const raw = loadFixture(fixture.name);
				const cleaned = cleanTerminalOutput(raw);

				expect(CONTROL_BYTE_PATTERN.test(cleaned)).toBe(false);
				expect(cleaned).not.toContain('\r');
				expect(cleaned).not.toContain('633;');
				expect(cleaned).not.toContain('powershell.exe');

				if (fixture.expected !== undefined) {
					expect(cleaned).toBe(fixture.expected);
				}
				if (fixture.contains) {
					for (const snippet of fixture.contains) {
						expect(cleaned).toContain(snippet);
					}
				}
			});
		}
	});
});

describe('truncateTerminalOutput', () => {
	it('returns empty and short outputs unchanged without a marker', () => {
		expect(truncateTerminalOutput('')).toBe('');
		const short = 'Error: something went wrong\n    at main.ts:12';
		expect(truncateTerminalOutput(short)).toBe(short);
		expect(truncateTerminalOutput(short)).not.toContain(TRUNCATION_MARKER);
	});

	it('returns output of exactly 12,000 characters unchanged', () => {
		const exact = 'x'.repeat(MAX_OUTPUT_LENGTH);
		const result = truncateTerminalOutput(exact);
		expect(result).toBe(exact);
		expect(result.length).toBe(MAX_OUTPUT_LENGTH);
		expect(result).not.toContain(TRUNCATION_MARKER);
	});

	it('truncates 12,001-character output to exactly 12,000 with marker, head, and tail', () => {
		const headPrefix = 'HEAD_START_';
		const tailSuffix = '_TAIL_FINAL_ERROR';
		const middle = 'm'.repeat(12_001 - headPrefix.length - tailSuffix.length);
		const input = `${headPrefix}${middle}${tailSuffix}`;
		const result = truncateTerminalOutput(input);

		expect(result.length).toBe(MAX_OUTPUT_LENGTH);
		expect(result).toContain(TRUNCATION_MARKER);
		expect(result.startsWith(headPrefix)).toBe(true);
		expect(result.endsWith(tailSuffix)).toBe(true);

		const [head, tail] = result.split(TRUNCATION_MARKER);
		expect(head.length).toBe(2_000);
		expect(tail.length).toBe(MAX_OUTPUT_LENGTH - TRUNCATION_MARKER.length - 2_000);
	});

	it('truncates very large output while preserving head context and final error line', () => {
		const head = 'CMD_HEADER\n'.repeat(20);
		const filler = 'log output line\n'.repeat(4_000);
		const finalError = 'RuntimeError: final fatal failure';
		const input = `${head}${filler}${finalError}`;
		const result = truncateTerminalOutput(input);

		expect(result.length).toBeLessThanOrEqual(MAX_OUTPUT_LENGTH);
		expect(result).toContain(TRUNCATION_MARKER);
		expect(result.startsWith('CMD_HEADER\n')).toBe(true);
		expect(result.endsWith(finalError)).toBe(true);
	});

	it('does not split UTF-16 surrogate pairs at the head or tail boundaries', () => {
		const tailLength = MAX_OUTPUT_LENGTH - TRUNCATION_MARKER.length - 2_000;

		// Surrogate pair straddling index 2,000 (1999, 2000)
		const emojiAtHead = `${'a'.repeat(1_999)}🚀${'b'.repeat(12_000)}`;
		const headResult = truncateTerminalOutput(emojiAtHead);
		expect(headResult.length).toBeLessThanOrEqual(MAX_OUTPUT_LENGTH);
		expect(hasLoneSurrogate(headResult)).toBe(false);
		expect(headResult.startsWith('a'.repeat(1_999) + TRUNCATION_MARKER)).toBe(true);

		// Surrogate pair straddling tailStart (4029, 4030 for length 14,000)
		const totalLength = 14_000;
		const tailStart = totalLength - tailLength;
		const emojiAtTail = `${'x'.repeat(tailStart - 1)}🔥${'y'.repeat(totalLength - tailStart - 1)}`;
		const tailResult = truncateTerminalOutput(emojiAtTail);
		expect(tailResult.length).toBeLessThanOrEqual(MAX_OUTPUT_LENGTH);
		expect(hasLoneSurrogate(tailResult)).toBe(false);
		expect(tailResult.endsWith(TRUNCATION_MARKER + 'y'.repeat(totalLength - tailStart - 1))).toBe(true);
	});

	it('preserves final traceback line through clean -> truncate pipeline', () => {
		const rawPython = loadFixture('powershell-python-traceback.raw.txt');
		const largeRaw = `${'\x1b[33mwarning line\x1b[0m\r\n'.repeat(1_000)}${rawPython}`;
		const processed = truncateTerminalOutput(cleanTerminalOutput(largeRaw));

		expect(processed.length).toBeLessThanOrEqual(MAX_OUTPUT_LENGTH);
		expect(CONTROL_BYTE_PATTERN.test(processed)).toBe(false);
		expect(processed).not.toContain('\r');
		expect(processed.endsWith('Exception: KIVO test error')).toBe(true);
	});
});
