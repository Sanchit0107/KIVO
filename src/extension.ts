import * as vscode from 'vscode';
import { createTerminalCapture, type TerminalExecutionRecord } from './capture/capture';
import { cleanTerminalOutput, MAX_OUTPUT_LENGTH, TRUNCATION_MARKER } from './capture/clean';

const HEAD_LENGTH = 2_000;

function adjustHeadEnd(text: string, index: number): number {
	if (index > 0 && index < text.length) {
		const prev = text.charCodeAt(index - 1);
		const curr = text.charCodeAt(index);
		if (prev >= 0xd800 && prev <= 0xdbff && curr >= 0xdc00 && curr <= 0xdfff) {
			return index - 1;
		}
	}
	return index;
}

function adjustTailStart(text: string, index: number): number {
	if (index > 0 && index < text.length) {
		const prev = text.charCodeAt(index - 1);
		const curr = text.charCodeAt(index);
		if (prev >= 0xd800 && prev <= 0xdbff && curr >= 0xdc00 && curr <= 0xdfff) {
			return index + 1;
		}
	}
	return index;
}

function fitOutputToBudget(output: string, maxLength: number): string {
	if (output.length <= maxLength) {
		return output;
	}
	if (maxLength <= 0) {
		return '';
	}
	if (maxLength <= TRUNCATION_MARKER.length) {
		const tailStart = adjustTailStart(output, output.length - maxLength);
		return output.slice(tailStart);
	}

	const budget = maxLength - TRUNCATION_MARKER.length;
	const headLength = Math.min(HEAD_LENGTH, Math.floor(budget * 0.2));
	const tailLength = budget - headLength;

	const headEnd = adjustHeadEnd(output, headLength);
	const tailStart = adjustTailStart(output, output.length - tailLength);

	return `${output.slice(0, headEnd)}${TRUNCATION_MARKER}${output.slice(tailStart)}`;
}

function formatCaptureDocument(record: TerminalExecutionRecord, cleanedOutput: string): string {
	const commandLine = record.commandLine.trim() || '(unavailable)';
	const status = record.isRunning ? 'Running' : 'Completed';
	const exitCode = record.exitCode !== undefined ? String(record.exitCode) : 'unavailable';

	const metadataLines = [
		`Terminal: ${record.terminalName}`,
		`Command: ${commandLine}`,
		`Status: ${status}`,
		`Exit Code: ${exitCode}`,
		'--- Output ---',
	];

	const prefix = `${metadataLines.join('\n')}\n`;
	const suffix = '\n';
	const maxOutputLength = MAX_OUTPUT_LENGTH - prefix.length - suffix.length;

	if (maxOutputLength < 0) {
		const end = adjustHeadEnd(prefix, MAX_OUTPUT_LENGTH);
		return prefix.slice(0, end);
	}

	const fittedOutput = fitOutputToBudget(cleanedOutput, maxOutputLength);
	return `${prefix}${fittedOutput}${suffix}`;
}

export function activate(context: vscode.ExtensionContext): void {
	const terminalCapture = createTerminalCapture();
	terminalCapture.start();

	const explainDisposable = vscode.commands.registerCommand('kivo.explain', async () => {
		if (!vscode.window.activeTerminal) {
			vscode.window.showInformationMessage(
				'KIVO: No active terminal found. Open a terminal and run a command first.'
			);
			return;
		}

		const record = terminalCapture.getLatestForActiveTerminal();
		if (!record) {
			vscode.window.showInformationMessage(
				'KIVO: No captured output is available for the active terminal yet.'
			);
			return;
		}

		const cleanedOutput = cleanTerminalOutput(record.rawOutput);
		if (cleanedOutput.length === 0) {
			const message = record.isRunning
				? 'KIVO: The command is still running and has not produced any readable output yet.'
				: 'KIVO: The latest command produced no readable output to display.';
			vscode.window.showInformationMessage(message);
			return;
		}

		const content = formatCaptureDocument(record, cleanedOutput);

		try {
			const document = await vscode.workspace.openTextDocument({
				content,
				language: 'plaintext',
			});
			await vscode.window.showTextDocument(document, { preview: true });
		} catch {
			vscode.window.showErrorMessage(
				'KIVO: Unable to open the captured terminal output document.'
			);
		}
	});

	context.subscriptions.push(explainDisposable, terminalCapture);
}

export function deactivate(): void {}
