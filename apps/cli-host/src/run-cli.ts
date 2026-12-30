import { parseActionCommand, runActionCommand } from "./action-command.js";
import { parseDebugCommand, runDebugCommand } from "./debug-command.js";
import { parseHostCommand, runHostCommand } from "./host-command.js";
import { type RunAgentCliOptions, runAgentCli } from "./run-agent-cli.js";

const HELP_TEXT = `Usage:
  vetta [options] [@files...] [messages...]
  vetta host <subcommand> [options]
  vetta action <subcommand> [options]
  vetta debug <subcommand> [options]
  vetta agent [options] [@files...] [messages...]

Options:
  -h, --help            Show this help text.
  --version, -v         Show agent version.

Commands:
  host status           Inspect running Desktop workspace, worktree, terminals, and URLs.
  host worktree         List, inspect, create, or remove git worktrees.
  host terminal         List, read output from, or send input to hosted terminals.
  host ports            Scan listening local ports and advertised dev URLs.
  host browser          Open a local or HTTP(S) URL in the built-in preview browser.
  action search         Search GUI actions.
  action describe       Describe a GUI action.
  action run            Run a GUI action.
  debug search          Search development-only Debug capabilities.
  debug describe        Describe a Debug capability.
  debug run             Run a Debug capability.
  agent                 Run the coding agent explicitly.

Run "vetta agent --help" for coding-agent options.
Run "vetta host --help" for workspace host coordination options.
Run "vetta action --help" for GUI action options.
Run "vetta debug --help" for development Debug options.
`;

function isTopLevelHelp(argv: string[]): boolean {
	return argv.length === 0 || argv[0] === "-h" || argv[0] === "--help";
}

export async function runCli(argv: string[], options: RunAgentCliOptions = {}): Promise<void> {
	if (isTopLevelHelp(argv)) {
		process.stdout.write(HELP_TEXT);
		return;
	}

	const hostCommand = parseHostCommand(argv);
	if (hostCommand) {
		process.exitCode = await runHostCommand(hostCommand);
		return;
	}

	const actionCommand = parseActionCommand(argv);
	if (actionCommand) {
		process.exitCode = await runActionCommand(actionCommand);
		return;
	}

	const debugCommand = parseDebugCommand(argv);
	if (debugCommand) {
		process.exitCode = await runDebugCommand(debugCommand);
		return;
	}

	await runAgentCli(argv[0] === "agent" ? argv.slice(1) : argv, options);
}
