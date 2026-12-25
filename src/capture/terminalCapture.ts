import * as vscode from 'vscode';

interface ExecutionRecord {
	readonly id: number;
	readonly terminalName: string;
	readonly commandLine: string;
	readonly chunks: string[];
	readError?: unknown;
	streamDone: Promise<void>;
}

/**
 * Registers temporary Day 2 terminal shell execution listeners to evaluate
 * VS Code shell integration accuracy, including raw output reading via
 * `execution.read()`. Returns a disposable that cleans up all listeners and
 * the temporary Output channel when disposed.
 */
export function registerTerminalCapture(): vscode.Disposable {
	const outputChannel = vscode.window.createOutputChannel('KIVO (Day 2 Capture)');
	const activeExecutions = new Map<vscode.TerminalShellExecution, ExecutionRecord>();
	let nextExecutionId = 1;
	let disposed = false;

	const consumeExecutionOutput = async (
		execution: vscode.TerminalShellExecution,
		record: ExecutionRecord
	): Promise<void> => {
		try {
			// Called synchronously inside the start listener (before any await)
			// so we begin reading immediately and avoid missing early output.
			const stream = execution.read();
			for await (const chunk of stream) {
				if (disposed) {
					break;
				}
				record.chunks.push(chunk);
			}
		} catch (error) {
			record.readError = error;
		}
	};

	const startDisposable = vscode.window.onDidStartTerminalShellExecution(
		(event: vscode.TerminalShellExecutionStartEvent) => {
			if (disposed) {
				return;
			}

			const record: ExecutionRecord = {
				id: nextExecutionId++,
				terminalName: event.terminal.name.trim() || '(unnamed terminal)',
				commandLine: event.execution.commandLine.value || '(unavailable)',
				chunks: [],
				streamDone: Promise.resolve(),
			};

			// Register before invoking the consumer so the execution is always tracked.
			activeExecutions.set(event.execution, record);
			record.streamDone = consumeExecutionOutput(event.execution, record);
		}
	);

	const endDisposable = vscode.window.onDidEndTerminalShellExecution(
		(event: vscode.TerminalShellExecutionEndEvent) => {
			if (disposed) {
				return;
			}

			const record = activeExecutions.get(event.execution);
			if (!record) {
				writeExecutionReport(outputChannel, {
					id: nextExecutionId++,
					terminalName: event.terminal.name.trim() || '(unnamed terminal)',
					commandLine: event.execution.commandLine.value || '(unavailable)',
					chunks: [],
					streamDone: Promise.resolve(),
				}, event.execution.commandLine.value || '(unavailable)', event.exitCode, true);
				return;
			}

			activeExecutions.delete(event.execution);

			// Wait for the output stream to finish draining so no trailing chunks are lost.
			void record.streamDone.then(() => {
				if (disposed) {
					return;
				}
				const commandLine = event.execution.commandLine.value || record.commandLine;
				writeExecutionReport(outputChannel, record, commandLine, event.exitCode, false);
			});
		}
	);

	const cleanupDisposable = new vscode.Disposable(() => {
		disposed = true;
		activeExecutions.clear();
	});

	return vscode.Disposable.from(cleanupDisposable, startDisposable, endDisposable, outputChannel);
}

function writeExecutionReport(
	outputChannel: vscode.OutputChannel,
	record: ExecutionRecord,
	commandLine: string,
	exitCode: number | undefined,
	missedStart: boolean
): void {
	const exitCodeLabel = exitCode !== undefined ? String(exitCode) : 'unavailable';
	const rawOutput = record.chunks.join('');

	outputChannel.appendLine(`=== Execution #${record.id} ===`);
	outputChannel.appendLine(`Terminal: ${record.terminalName}`);
	outputChannel.appendLine(`Command: ${commandLine}`);
	outputChannel.appendLine(`Exit Code: ${exitCodeLabel}`);
	outputChannel.appendLine(`Chunks Captured: ${record.chunks.length}`);
	outputChannel.appendLine('--- Raw Output ---');

	if (missedStart) {
		outputChannel.appendLine('(start event was not observed; output stream unavailable)');
	} else if (rawOutput.length > 0) {
		outputChannel.append(rawOutput);
		if (!rawOutput.endsWith('\n')) {
			outputChannel.appendLine('');
		}
	} else {
		outputChannel.appendLine('(no output captured)');
	}

	if (record.readError !== undefined) {
		const message = record.readError instanceof Error
			? record.readError.message
			: String(record.readError);
		outputChannel.appendLine('--- Read Error ---');
		outputChannel.appendLine(message);
	}

	outputChannel.appendLine(`=== End Execution #${record.id} ===`);
	outputChannel.appendLine('');
}
