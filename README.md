# KIVO

**An AI-powered terminal error assistant for Visual Studio Code.**

KIVO aims to help developers understand and fix terminal errors without manually copying and pasting error logs into an AI tool.

The goal is simple: capture relevant terminal output, prepare the context, and help developers understand what went wrong and how to fix it.

> **Project status:** Early development — terminal capture and output-cleaning foundation completed. AI-powered error analysis is not implemented yet.

---

## Current Features

KIVO currently provides the following functionality:

- **Terminal output capture:** Captures command output using the VS Code Shell Integration API.
- **Latest execution tracking:** Maintains the latest execution record for each terminal.
- **Output cleaning:** Removes ANSI escape sequences and terminal control characters.
- **Output normalization:** Normalizes line endings and handles common terminal progress-line rewrites.
- **Output size management:** Limits the final capture document to 12,000 characters while preserving the beginning and end of the output.
- **Error context display:** Opens the cleaned terminal output in a temporary VS Code document.
- **Running process support:** Allows users to inspect output from commands that are still running.
- **Terminal cleanup:** Removes stored execution records when a terminal closes.
- **Clear command handling:** Ignores standalone `clear` and `cls` commands.

## Terminal Compatibility

KIVO uses the VS Code Shell Integration API to capture terminal output.

The following environments and workflows have been tested successfully:

| Terminal | Status |
|---|---|
| PowerShell | Tested |
| Git Bash | Tested |
| Windows CMD | Not supported in the tested environment |

Tested command scenarios include:

- Python exceptions and tracebacks.
- Node.js exceptions.
- Failed npm package installations.
- Output from running processes, such as an HTTP server.
- Large terminal output and truncation.

**Note:** Terminal capture depends on VS Code shell integration. Compatibility and accuracy may vary across shells and terminal configurations. Complex dynamic terminal interfaces, such as applications using extensive cursor movement, may not be reconstructed perfectly. Output exceeding the configured limit is truncated.

---

## How It Currently Works

1. A developer executes a command in a VS Code integrated terminal.
2. KIVO listens for terminal execution events through the VS Code Shell Integration API.
3. It reads the output stream and maintains the latest execution record for that terminal.
4. The captured output is cleaned and normalized.
5. The output is limited to a maximum of 12,000 characters.
6. When the developer invokes **KIVO: Explain Error**, KIVO retrieves the latest available output from the active terminal.
7. KIVO displays the cleaned output and execution details in a temporary VS Code document.

At this stage, KIVO captures and prepares terminal context. Sending it to an AI model and generating explanations are planned future features.

---

## Privacy and Security

KIVO is being developed with a local-first and privacy-focused approach.

Current implementation:

- Terminal output is processed locally inside the VS Code extension.
- Captured execution records are maintained in memory.
- No terminal output is automatically uploaded to an external service.
- No AI API calls are currently made.
- No project-wide workspace scanning is performed.
- No backend, account system, or database is required.

The intended design is user-controlled: developers should be able to review the information before choosing to send it to an AI provider.

---

## Technology Stack

| Technology | Purpose |
|---|---|
| TypeScript | Extension development |
| VS Code Extension API | VS Code integration |
| VS Code Shell Integration API | Terminal execution and output capture |
| Node.js | Extension runtime |
| Vitest | Unit testing |
| esbuild | Extension bundling |
| Gemini API | Planned AI integration |

---

## Project Structure

```text
KIVO/
├── src/
│   ├── capture/
│   │   ├── capture.ts
│   │   ├── clean.ts
│   │   ├── clean.test.ts
│   │   ├── capture.test.ts
│   │   └── __fixtures__/
│   │       ├── powershell-python-traceback.raw.txt
│   │       ├── git-bash-python-traceback.raw.txt
│   │       ├── powershell-node-exception.raw.txt
│   │       ├── git-bash-node-exception.raw.txt
│   │       ├── powershell-npm-e404.raw.txt
│   │       ├── git-bash-npm-e404.raw.txt
│   │       ├── powershell-http-server.raw.txt
│   │       └── git-bash-http-server.raw.txt
│   └── extension.ts
├── docs/
├── package.json
├── package-lock.json
├── tsconfig.json
├── vitest.config.mjs
├── README.md
├── LICENSE
└── .gitignore
```

### Important Files

- `extension.ts` — Extension activation and registration of the KIVO command.
- `capture.ts` — Captures terminal execution output and tracks the latest execution for each terminal.
- `clean.ts` — Cleans terminal output, removes escape sequences, normalizes text, and handles output truncation.
- `capture.test.ts` — Unit tests for terminal capture behavior.
- `clean.test.ts` — Unit tests for output cleaning and truncation.
- `__fixtures__/` — Real terminal output samples collected during capture testing.
- `vitest.config.mjs` — Vitest configuration.

---

## Testing

KIVO currently has unit tests for its capture and cleaning modules.

**Unit test results:**
- 33 tests passed.
- 0 tests failed.
- 2 test files executed successfully.

**Manual testing in the VS Code Extension Development Host:**

| Test scenario | Result |
|---|---|
| Python exception | Passed |
| Node.js exception | Passed |
| Failed npm installation | Passed |
| Running HTTP server | Passed |
| No active terminal | Passed |
| Large output truncation | Passed |
| CMD compatibility | Skipped |

Build and compilation checks have also completed successfully.

Run the following commands to verify the project:

```bash
npm install
npm run compile
npm run test:unit
```

---

## Roadmap

KIVO is being developed incrementally.

- [x] Day 1 — Project setup and VS Code extension foundation.
- [x] Day 2 — Terminal capture feasibility testing.
- [x] Day 3 — Terminal capture, output cleaning, truncation, and unit tests.
- [ ] Day 4 — Improve terminal capture methods and introduce fallback options.
- [ ] Prepare terminal context for AI analysis.
- [ ] Integrate Gemini API.
- [ ] Implement AI-powered error explanations and suggested fixes.
- [ ] Build the KIVO user interface.
- [ ] Add conversation and follow-up capabilities.
- [ ] Improve privacy, security, and error handling.
- [ ] Complete testing and documentation.
- [ ] Prepare the extension for release.

---

## Development Philosophy

KIVO is intended to remain:

- **Simple:** Solve a specific developer problem without unnecessary complexity.
- **Local-first:** Keep terminal processing on the developer's machine wherever possible.
- **User-controlled:** Let developers decide what context is shared with an AI provider.
- **Modular:** Keep terminal capture, cleaning, context preparation, and AI providers independent.
- **Open-source:** Make the project accessible for developers to inspect, use, and contribute to.

---

## Contributing

Contributions, suggestions, and feedback are welcome.

If you find a bug, encounter an unsupported terminal configuration, or have an idea for improving KIVO, feel free to open an issue or submit a pull request.

---

## License

This project is licensed under the MIT License. See the [LICENSE](LICENSE) file for details.

---

**KIVO is currently under active development.** The terminal capture foundation is in place, and the next steps focus on making terminal context useful for AI-powered debugging.