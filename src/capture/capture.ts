import * as vscode from 'vscode';

/**
 * In-memory record of the latest meaningful command execution captured
 * for a specific VS Code terminal via shell integration.
 */
export interface TerminalExecutionRecord {
	readonly terminal: vscode.Terminal;
	readonly terminalName: string;
	readonly commandLine: string;
	readonly rawOutput: string;
	readonly exitCode: number | undefined;
	readonly startedAt: number | undefined;
	readonly endedAt: number | undefined;
	readonly isRunning: boolean;
	readonly readError?: unknown;
}

/**
 * Public interface for managing per-terminal shell integration capture.
 * All captured data is stored strictly in memory and is cleared per terminal
 * on close or globally on disposal.
 */
export interface TerminalCapture extends vscode.Disposable {
	/** Subscribes to terminal execution and lifecycle events. Idempotent. */
	start(): void;
	/**
	 * Returns the latest meaningful execution record (running or completed)
	 * for the specified terminal, if one exists.
	 */
	getLatestForTerminal(terminal: vscode.Terminal): TerminalExecutionRecord | undefined;
	/**
	 * Returns the latest meaningful execution record (running or completed)
	 * for `vscode.window.activeTerminal`, if one exists.
	 */
	getLatestForActiveTerminal(): TerminalExecutionRecord | undefined;
}

interface ExecutionState {
	readonly terminal: vscode.Terminal;
	readonly terminalName: string;
	readonly sequence: number;
	readonly startedAt: number | undefined;
	readonly chunks: string[];
	commandLine: string;
	endedAt: number | undefined;
	exitCode: number | undefined;
	isRunning: boolean;
	readError?: unknown;
	previousRecord?: ExecutionState;
	streamDone: Promise<void>;
}

const CLEAR_COMMAND_PATTERN = /^(?:clear|cls)$/i;

/**
 * Returns true when a command line represents a standalone `clear` or `cls`
 * command (ignoring surrounding whitespace and letter casing).
 */
export function isClearCommand(commandLine: string): boolean {
	return CLEAR_COMMAND_PATTERN.test(commandLine.trim());
}

function toExecutionRecord(state: ExecutionState): TerminalExecutionRecord {
	return {
		terminal: state.terminal,
		terminalName: state.terminalName,
		commandLine: state.commandLine,
		rawOutput: state.chunks.join(''),
		exitCode: state.exitCode,
		startedAt: state.startedAt,
		endedAt: state.endedAt,
		isRunning: state.isRunning,
		...(state.readError !== undefined ? { readError: state.readError } : {}),
	};
}

/**
 * Creates a modular, in-memory terminal capture manager backed by VS Code
 * shell integration events. Keeps the latest meaningful command output
 * (running or completed) separately for each terminal.
 */
export function createTerminalCapture(): TerminalCapture {
	const activeExecutions = new Map<vscode.TerminalShellExecution, ExecutionState>();
	const latestRecords = new Map<vscode.Terminal, ExecutionState>();
	const latestSequences = new WeakMap<vscode.Terminal, number>();
	const closedTerminals = new WeakSet<vscode.Terminal>();

	let listenerDisposable: vscode.Disposable | undefined;
	let nextSequence = 1;
	let disposed = false;

	const consumeExecutionOutput = async (
		execution: vscode.TerminalShellExecution,
		state: ExecutionState
	): Promise<void> => {
		try {
			// Called synchronously inside the start listener (before any await)
			// so reading begins immediately and early output chunks are not missed.
			const stream = execution.read();
			for await (const chunk of stream) {
				if (disposed || closedTerminals.has(state.terminal)) {
					break;
				}
				state.chunks.push(chunk);
			}
		} catch (error) {
			state.readError = error;
		}
	};

	const setLatestIfNewest = (state: ExecutionState): void => {
		if (disposed || closedTerminals.has(state.terminal)) {
			return;
		}

		// Guard against an older execution overwriting a newer one.
		const previousSequence = latestSequences.get(state.terminal) ?? 0;
		if (state.sequence < previousSequence) {
			return;
		}

		latestSequences.set(state.terminal, state.sequence);
		latestRecords.set(state.terminal, state);
	};

	const handleExecutionStart = (event: vscode.TerminalShellExecutionStartEvent): void => {
		if (disposed || closedTerminals.has(event.terminal)) {
			return;
		}

		const commandLine = event.execution.commandLine.value;
		const previous = latestRecords.get(event.terminal);
		const state: ExecutionState = {
			terminal: event.terminal,
			terminalName: resolveTerminalName(event.terminal),
			sequence: nextSequence++,
			startedAt: Date.now(),
			chunks: [],
			commandLine,
			endedAt: undefined,
			exitCode: undefined,
			isRunning: true,
			streamDone: Promise.resolve(),
		};

		// Track before calling read() so concurrent executions remain isolated.
		activeExecutions.set(event.execution, state);

		// Expose running executions immediately unless already known to be clear/cls.
		// If start commandLine is blank, retain a temporary reference so we can
		// restore the previous meaningful record if it resolves to clear/cls at end.
		if (!isClearCommand(commandLine)) {
			if (commandLine.trim().length === 0 && previous !== undefined) {
				state.previousRecord = previous;
			}
			setLatestIfNewest(state);
		}

		state.streamDone = consumeExecutionOutput(event.execution, state);
	};

	const handleExecutionEnd = (event: vscode.TerminalShellExecutionEndEvent): void => {
		if (disposed || closedTerminals.has(event.terminal)) {
			return;
		}

		const endedAt = Date.now();
		const finalExitCode = event.exitCode;
		const endCommandLine = event.execution.commandLine.value;
		const active = activeExecutions.get(event.execution);

		if (!active) {
			if (isClearCommand(endCommandLine)) {
				return;
			}

			setLatestIfNewest({
				terminal: event.terminal,
				terminalName: resolveTerminalName(event.terminal),
				sequence: nextSequence++,
				startedAt: undefined,
				chunks: [],
				commandLine: endCommandLine,
				endedAt,
				exitCode: finalExitCode,
				isRunning: false,
				streamDone: Promise.resolve(),
			});
			return;
		}

		// Wait for the output stream to finish draining (including settling on a
		// read error) before updating final metadata, marking the execution
		// complete, and removing it from active tracking.
		void active.streamDone.then(() => {
			if (disposed || closedTerminals.has(active.terminal)) {
				active.previousRecord = undefined;
				activeExecutions.delete(event.execution);
				return;
			}

			const previousRecord = active.previousRecord;
			active.previousRecord = undefined;

			const finalCommandLine = endCommandLine || active.commandLine;
			active.commandLine = finalCommandLine;
			active.exitCode = finalExitCode;
			active.endedAt = endedAt;
			active.isRunning = false;
			activeExecutions.delete(event.execution);

			if (isClearCommand(finalCommandLine)) {
				// Restore previous meaningful record only if this execution was
				// temporarily exposed with an empty start commandLine.
				if (latestRecords.get(active.terminal) === active) {
					if (previousRecord !== undefined && !closedTerminals.has(active.terminal)) {
						latestRecords.set(active.terminal, previousRecord);
						latestSequences.set(active.terminal, previousRecord.sequence);
					} else {
						latestRecords.delete(active.terminal);
						latestSequences.delete(active.terminal);
					}
				}
				return;
			}

			// Ensure executions whose commandLine was initially clear/empty still
			// become the latest record if they resolved to a meaningful command at end.
			setLatestIfNewest(active);
		});
	};

	const handleTerminalClose = (terminal: vscode.Terminal): void => {
		closedTerminals.add(terminal);
		latestRecords.delete(terminal);
		latestSequences.delete(terminal);

		// Remove any in-flight executions belonging to the closed terminal.
		for (const [execution, active] of activeExecutions) {
			if (active.terminal === terminal) {
				active.previousRecord = undefined;
				activeExecutions.delete(execution);
			}
		}
	};

	return {
		start(): void {
			if (disposed || listenerDisposable !== undefined) {
				return;
			}

			const startDisposable = vscode.window.onDidStartTerminalShellExecution(handleExecutionStart);
			const endDisposable = vscode.window.onDidEndTerminalShellExecution(handleExecutionEnd);
			const closeDisposable = vscode.window.onDidCloseTerminal(handleTerminalClose);

			listenerDisposable = vscode.Disposable.from(
				startDisposable,
				endDisposable,
				closeDisposable
			);
		},

		getLatestForTerminal(terminal: vscode.Terminal): TerminalExecutionRecord | undefined {
			const state = latestRecords.get(terminal);
			return state ? toExecutionRecord(state) : undefined;
		},

		getLatestForActiveTerminal(): TerminalExecutionRecord | undefined {
			const activeTerminal = vscode.window.activeTerminal;
			if (!activeTerminal) {
				return undefined;
			}
			const state = latestRecords.get(activeTerminal);
			return state ? toExecutionRecord(state) : undefined;
		},

		dispose(): void {
			if (disposed) {
				return;
			}
			disposed = true;
			listenerDisposable?.dispose();
			listenerDisposable = undefined;
			for (const active of activeExecutions.values()) {
				active.previousRecord = undefined;
			}
			activeExecutions.clear();
			latestRecords.clear();
		},
	};
}

function resolveTerminalName(terminal: vscode.Terminal): string {
	return terminal.name.trim() || '(unnamed terminal)';
}
