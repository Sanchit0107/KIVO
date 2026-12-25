import { beforeEach, describe, expect, it, vi } from 'vitest';

type Listener<T> = (event: T) => void;

interface MockEmitter<T> {
	event: (listener: Listener<T>) => { dispose: () => void };
	fire: (value: T) => void;
	listenerCount: () => number;
	reset: () => void;
}

function createMockEmitter<T>(): MockEmitter<T> {
	const listeners = new Set<Listener<T>>();
	return {
		event: (listener: Listener<T>) => {
			listeners.add(listener);
			return {
				dispose: () => {
					listeners.delete(listener);
				},
			};
		},
		fire: (value: T) => {
			for (const listener of [...listeners]) {
				listener(value);
			}
		},
		listenerCount: () => listeners.size,
		reset: () => {
			listeners.clear();
		},
	};
}

const mockState = vi.hoisted(() => ({
	startEmitter: null as unknown as MockEmitter<unknown>,
	endEmitter: null as unknown as MockEmitter<unknown>,
	closeEmitter: null as unknown as MockEmitter<unknown>,
	activeTerminal: undefined as unknown,
}));

vi.mock('vscode', () => {
	mockState.startEmitter = createMockEmitter();
	mockState.endEmitter = createMockEmitter();
	mockState.closeEmitter = createMockEmitter();

	class MockDisposable {
		constructor(private readonly callback: () => void) {}
		dispose(): void {
			this.callback();
		}
		static from(...items: { dispose: () => void }[]): MockDisposable {
			return new MockDisposable(() => {
				for (const item of items) {
					item.dispose();
				}
			});
		}
	}

	return {
		Disposable: MockDisposable,
		window: {
			get activeTerminal() {
				return mockState.activeTerminal;
			},
			onDidStartTerminalShellExecution: (listener: Listener<unknown>) =>
				mockState.startEmitter.event(listener),
			onDidEndTerminalShellExecution: (listener: Listener<unknown>) =>
				mockState.endEmitter.event(listener),
			onDidCloseTerminal: (listener: Listener<unknown>) =>
				mockState.closeEmitter.event(listener),
		},
	};
});

import type * as vscode from 'vscode';
import { createTerminalCapture, isClearCommand } from './capture';

interface ControlledStream {
	iterable: AsyncIterable<string>;
	push: (chunk: string) => void;
	close: () => void;
	fail: (error: unknown) => void;
}

function createControlledStream(): ControlledStream {
	const buffer: string[] = [];
	let pendingResolve: ((result: IteratorResult<string>) => void) | undefined;
	let pendingReject: ((reason?: unknown) => void) | undefined;
	let closed = false;
	let failedError: { value: unknown } | undefined;

	const iterable: AsyncIterable<string> = {
		[Symbol.asyncIterator](): AsyncIterator<string> {
			return {
				next(): Promise<IteratorResult<string>> {
					if (buffer.length > 0) {
						return Promise.resolve({ value: buffer.shift() as string, done: false });
					}
					if (failedError !== undefined) {
						const err = failedError.value;
						failedError = undefined;
						return Promise.reject(err);
					}
					if (closed) {
						return Promise.resolve({ value: undefined, done: true });
					}
					return new Promise<IteratorResult<string>>((resolve, reject) => {
						pendingResolve = resolve;
						pendingReject = reject;
					});
				},
			};
		},
	};

	return {
		iterable,
		push(chunk: string): void {
			if (pendingResolve) {
				const resolve = pendingResolve;
				pendingResolve = undefined;
				pendingReject = undefined;
				resolve({ value: chunk, done: false });
			} else {
				buffer.push(chunk);
			}
		},
		close(): void {
			closed = true;
			if (pendingResolve) {
				const resolve = pendingResolve;
				pendingResolve = undefined;
				pendingReject = undefined;
				resolve({ value: undefined, done: true });
			}
		},
		fail(error: unknown): void {
			if (pendingReject) {
				const reject = pendingReject;
				pendingResolve = undefined;
				pendingReject = undefined;
				reject(error);
			} else {
				failedError = { value: error };
			}
		},
	};
}

function makeTerminal(name: string): vscode.Terminal {
	return { name } as unknown as vscode.Terminal;
}

function makeExecution(commandLine: string, stream: ControlledStream): vscode.TerminalShellExecution {
	return {
		commandLine: { value: commandLine, confidence: 2, isTrusted: true },
		read: () => stream.iterable,
	} as unknown as vscode.TerminalShellExecution;
}

async function flushMicrotasks(ticks = 5): Promise<void> {
	for (let i = 0; i < ticks; i++) {
		await Promise.resolve();
	}
}

describe('isClearCommand', () => {
	it('matches standalone clear and cls with whitespace and case variations', () => {
		expect(isClearCommand('clear')).toBe(true);
		expect(isClearCommand('  CLEAR  ')).toBe(true);
		expect(isClearCommand('\tcls\r\n')).toBe(true);
		expect(isClearCommand('CLS')).toBe(true);
	});

	it('does not match unrelated commands containing clear or cls', () => {
		expect(isClearCommand('clear-cache')).toBe(false);
		expect(isClearCommand('npm run clear')).toBe(false);
		expect(isClearCommand('echo cls')).toBe(false);
		expect(isClearCommand('clear --help')).toBe(false);
		expect(isClearCommand('')).toBe(false);
	});
});

describe('createTerminalCapture', () => {
	beforeEach(() => {
		mockState.startEmitter.reset();
		mockState.endEmitter.reset();
		mockState.closeEmitter.reset();
		mockState.activeTerminal = undefined;
	});

	it('exposes live output while running and waits for stream drain before marking complete', async () => {
		const capture = createTerminalCapture();
		capture.start();

		const terminal = makeTerminal('PowerShell');
		mockState.activeTerminal = terminal;
		const stream = createControlledStream();
		const execution = makeExecution('python app.py', stream);

		mockState.startEmitter.fire({ terminal, execution });
		stream.push('chunk-1\n');
		await flushMicrotasks();

		const running = capture.getLatestForActiveTerminal();
		expect(running).toBeDefined();
		expect(running?.isRunning).toBe(true);
		expect(running?.rawOutput).toBe('chunk-1\n');
		expect(running?.exitCode).toBeUndefined();
		expect(running?.endedAt).toBeUndefined();

		// Fire end before stream closes; record must stay running until drained.
		mockState.endEmitter.fire({ terminal, execution, exitCode: 1 });
		await flushMicrotasks();

		const draining = capture.getLatestForTerminal(terminal);
		expect(draining?.isRunning).toBe(true);

		stream.push('Exception: final');
		stream.close();
		await flushMicrotasks();

		const completed = capture.getLatestForTerminal(terminal);
		expect(completed?.isRunning).toBe(false);
		expect(completed?.exitCode).toBe(1);
		expect(completed?.endedAt).toBeTypeOf('number');
		expect(completed?.rawOutput).toBe('chunk-1\nException: final');

		capture.dispose();
	});

	it('isolates concurrent executions across different terminals and tracks activeTerminal', async () => {
		const capture = createTerminalCapture();
		capture.start();

		const t1 = makeTerminal('Terminal-1');
		const t2 = makeTerminal('Terminal-2');
		const s1 = createControlledStream();
		const s2 = createControlledStream();
		const e1 = makeExecution('cmd-one', s1);
		const e2 = makeExecution('cmd-two', s2);

		mockState.startEmitter.fire({ terminal: t1, execution: e1 });
		mockState.startEmitter.fire({ terminal: t2, execution: e2 });

		s1.push('out-from-1');
		s2.push('out-from-2');
		s1.close();
		s2.close();

		mockState.endEmitter.fire({ terminal: t1, execution: e1, exitCode: 0 });
		mockState.endEmitter.fire({ terminal: t2, execution: e2, exitCode: 2 });
		await flushMicrotasks();

		expect(capture.getLatestForTerminal(t1)?.rawOutput).toBe('out-from-1');
		expect(capture.getLatestForTerminal(t1)?.exitCode).toBe(0);
		expect(capture.getLatestForTerminal(t2)?.rawOutput).toBe('out-from-2');
		expect(capture.getLatestForTerminal(t2)?.exitCode).toBe(2);

		mockState.activeTerminal = t2;
		expect(capture.getLatestForActiveTerminal()?.commandLine).toBe('cmd-two');

		mockState.activeTerminal = undefined;
		expect(capture.getLatestForActiveTerminal()).toBeUndefined();

		capture.dispose();
	});

	it('preserves previous meaningful record when clear or cls runs', async () => {
		const capture = createTerminalCapture();
		capture.start();

		const terminal = makeTerminal('PowerShell');
		const s1 = createControlledStream();
		const e1 = makeExecution('node crash.js', s1);
		mockState.startEmitter.fire({ terminal, execution: e1 });
		s1.push('Error: boom');
		s1.close();
		mockState.endEmitter.fire({ terminal, execution: e1, exitCode: 1 });
		await flushMicrotasks();

		const s2 = createControlledStream();
		const e2 = makeExecution('  CLEAR  ', s2);
		mockState.startEmitter.fire({ terminal, execution: e2 });
		s2.push('\x1b[2J');
		s2.close();
		mockState.endEmitter.fire({ terminal, execution: e2, exitCode: 0 });
		await flushMicrotasks();

		const record = capture.getLatestForTerminal(terminal);
		expect(record?.commandLine).toBe('node crash.js');
		expect(record?.rawOutput).toBe('Error: boom');
		expect(record?.exitCode).toBe(1);

		capture.dispose();
	});

	it('cleans up terminal records and ignores late stream drains after terminal close', async () => {
		const capture = createTerminalCapture();
		capture.start();

		const terminal = makeTerminal('Git Bash');
		const stream = createControlledStream();
		const execution = makeExecution('python -m http.server 8000', stream);

		mockState.startEmitter.fire({ terminal, execution });
		stream.push('Serving HTTP...');
		await flushMicrotasks();
		expect(capture.getLatestForTerminal(terminal)).toBeDefined();

		mockState.endEmitter.fire({ terminal, execution, exitCode: 1 });
		mockState.closeEmitter.fire(terminal);
		expect(capture.getLatestForTerminal(terminal)).toBeUndefined();

		stream.push('late chunk');
		stream.close();
		await flushMicrotasks();
		expect(capture.getLatestForTerminal(terminal)).toBeUndefined();

		capture.dispose();
	});

	it('handles stream read errors without leaving a record permanently running', async () => {
		const capture = createTerminalCapture();
		capture.start();

		const terminal = makeTerminal('PowerShell');
		const stream = createControlledStream();
		const execution = makeExecution('failing-stream', stream);
		const readFailure = new Error('stream broken');

		mockState.startEmitter.fire({ terminal, execution });
		stream.push('partial output');
		await flushMicrotasks();

		mockState.endEmitter.fire({ terminal, execution, exitCode: 1 });
		stream.fail(readFailure);
		await flushMicrotasks();

		const record = capture.getLatestForTerminal(terminal);
		expect(record?.isRunning).toBe(false);
		expect(record?.rawOutput).toBe('partial output');
		expect(record?.exitCode).toBe(1);
		expect(record?.readError).toBe(readFailure);

		capture.dispose();
	});

	it('restores the previous meaningful record when an empty start commandLine resolves to clear at end', async () => {
		const capture = createTerminalCapture();
		capture.start();

		const terminal = makeTerminal('PowerShell');
		const s1 = createControlledStream();
		const e1 = makeExecution('python fail.py', s1);
		mockState.startEmitter.fire({ terminal, execution: e1 });
		s1.push('ValueError: bad');
		s1.close();
		mockState.endEmitter.fire({ terminal, execution: e1, exitCode: 1 });
		await flushMicrotasks();

		const s2 = createControlledStream();
		const e2 = {
			commandLine: { value: '', confidence: 0, isTrusted: false },
			read: () => s2.iterable,
		} as unknown as vscode.TerminalShellExecution;
		mockState.startEmitter.fire({ terminal, execution: e2 });
		s2.push('\x1b[2J');
		s2.close();

		(e2 as { commandLine: { value: string } }).commandLine = { value: 'cls' };
		mockState.endEmitter.fire({ terminal, execution: e2, exitCode: 0 });
		await flushMicrotasks();

		const record = capture.getLatestForTerminal(terminal);
		expect(record?.commandLine).toBe('python fail.py');
		expect(record?.rawOutput).toBe('ValueError: bad');
		expect(record?.exitCode).toBe(1);

		capture.dispose();
	});

	it('does not let an older execution overwrite a newer execution when it finishes later', async () => {
		const capture = createTerminalCapture();
		capture.start();

		const terminal = makeTerminal('Git Bash');
		const olderStream = createControlledStream();
		const newerStream = createControlledStream();
		const olderExec = makeExecution('older-cmd', olderStream);
		const newerExec = makeExecution('newer-cmd', newerStream);

		mockState.startEmitter.fire({ terminal, execution: olderExec });
		mockState.startEmitter.fire({ terminal, execution: newerExec });

		newerStream.push('new output');
		newerStream.close();
		mockState.endEmitter.fire({ terminal, execution: newerExec, exitCode: 0 });
		await flushMicrotasks();

		olderStream.push('old output');
		olderStream.close();
		mockState.endEmitter.fire({ terminal, execution: olderExec, exitCode: 1 });
		await flushMicrotasks();

		const record = capture.getLatestForTerminal(terminal);
		expect(record?.commandLine).toBe('newer-cmd');
		expect(record?.rawOutput).toBe('new output');
		expect(record?.exitCode).toBe(0);

		capture.dispose();
	});

	it('prevents duplicate listeners on repeated start() calls and clears state on dispose()', () => {
		const capture = createTerminalCapture();
		capture.start();
		capture.start();

		expect(mockState.startEmitter.listenerCount()).toBe(1);
		expect(mockState.endEmitter.listenerCount()).toBe(1);
		expect(mockState.closeEmitter.listenerCount()).toBe(1);

		capture.dispose();
		expect(mockState.startEmitter.listenerCount()).toBe(0);
		expect(mockState.endEmitter.listenerCount()).toBe(0);
		expect(mockState.closeEmitter.listenerCount()).toBe(0);
	});
});
