import * as core from "@actions/core";
import * as exec from "@actions/exec";
import * as fs from "fs";
import * as os from "os";
import * as http from "node:http";
// Necessary for proper testing -- otherwise mocks ignored.
import * as self from "./tools.ts";

export interface Command {
  command: string[];
  environment?: Record<string, string>;
  sudo?: boolean;
  sudoOptions?: string[];
}

export function expandHome(p: string): string {
  if (p === "~" || p.startsWith("~/")) {
    p = os.homedir() + p.slice(1);
  }
  return p;
}

export function shellUser(): string {
  return os.userInfo().username;
}

export function fileExists(path: string): boolean {
  return fs.existsSync(path);
}

async function haveExecutable(path: string): Promise<boolean> {
  try {
    await fs.promises.access(path, fs.constants.X_OK);
  } catch {
    return false;
  }
  return true;
}

export async function haveSubcommand(
  tool: string,
  subcommand: string,
): Promise<boolean> {
  return (
    (await self.runCommand(
      { command: [tool, subcommand, "-h"] },
      {
        ignoreReturnCode: true,
      },
    )) === 0
  );
}

export async function ensureSnapd(): Promise<void> {
  const haveSnapd = await haveExecutable("/usr/bin/snap");
  if (!haveSnapd) {
    core.info("Installing snapd...");
    await self.runCommandWithRetry({
      command: ["apt-get", "update", "-q"],
      sudo: true,
    });
    await self.runCommandWithRetry({
      command: ["apt-get", "install", "-qy", "snapd"],
      sudo: true,
    });
  }
  // The Github worker environment has weird permissions on the root,
  // which trip up snap-confine.
  const root = await fs.promises.stat("/");
  if (root.uid !== 0 || root.gid !== 0) {
    await self.runCommand({
      command: ["chown", "root:root", "/"],
      sudo: true,
    });
  }
}

export async function ensureLXDNetwork(): Promise<void> {
  const mobyPackages: string[] = [
    "moby-buildx",
    "moby-engine",
    "moby-cli",
    "moby-compose",
    "moby-containerd",
    "moby-runc",
  ];
  const installedPackages: string[] = [];
  const options = { silent: true, ignoreReturnCode: true };
  for (const mobyPackage of mobyPackages) {
    if (
      (await self.runCommand(
        { command: ["dpkg", "-l", mobyPackage] },
        options,
      )) === 0
    ) {
      installedPackages.push(mobyPackage);
    }
  }
  core.info(
    `Installed docker related packages might interfere with LXD networking: ${installedPackages}`,
  );
  // Removing docker is the best option, but some pipelines depend on it.
  // https://linuxcontainers.org/lxd/docs/master/howto/network_bridge_firewalld/#prevent-issues-with-lxd-and-docker
  // https://github.com/canonical/lxd-cloud/blob/f20a64a8af42485440dcbfd370faf14137d2f349/test/includes/lxd.sh#L13-L23
  await self.runCommand({
    command: ["iptables", "-P", "FORWARD", "ACCEPT"],
    sudo: true,
  });
}

export async function ensureLXD(lxdChannel: string): Promise<void> {
  const haveDebLXD = await haveExecutable("/usr/bin/lxd");
  if (haveDebLXD) {
    core.info("Removing legacy .deb packaged LXD...");
    await self.runCommand({
      command: ["apt-get", "remove", "-qy", "lxd", "lxd-client"],
      sudo: true,
    });
  }

  // Install the requested version of LXD
  const haveSnapLXD = await haveExecutable("/snap/bin/lxd");
  if (!haveSnapLXD) {
    core.info("Installing LXD...");
    const installCommand = ["snap", "install", "lxd"];
    // An empty channel lets snapd pick its default channel for LXD.
    if (lxdChannel.length > 0) {
      installCommand.push("--channel", lxdChannel);
    }
    installCommand.push("--cohort", "+");
    await self.runCommandWithRetry({ command: installCommand, sudo: true });
  }

  // `usermod` would require a new user session to take effect, but the runner
  // user is already a member of "adm".
  core.info("Setting daemon group on LXD snap to adm...");
  await self.runCommand({
    command: ["snap", "set", "lxd", "daemon.group=adm"],
    sudo: true,
  });

  // Don't double-init LXD. Everything else in setup is reasonably idempotent,
  // but `lxd init` does extra work.
  const isInitialized =
    (await self.runCommand(
      { command: ["lxc", "storage", "show", "default"], sudo: true },
      {
        ignoreReturnCode: true,
        silent: true,
      },
    )) === 0;
  if (!isInitialized) {
    core.info("Initialising LXD...");
    await self.runCommand({
      command: ["lxd", "init", "--auto"],
      sudo: true,
    });
  }
  await ensureLXDNetwork();
}

export async function configureProLXD(): Promise<void> {
  core.info("Configuring LXD for pro builds");
  await self.runCommand({
    command: ["pro", "config", "set", "lxd_guest_attach=available"],
    sudo: true,
  });
  await self.runCommand({
    command: ["snap", "restart", "lxd"],
    sudo: true,
  });
}

export async function ensureCraftTool(
  name: string,
  channel: string,
  revision: string,
): Promise<void> {
  const haveSnap = await haveExecutable(`/snap/bin/${name}`);
  core.info(`Installing ${name}...`);
  const installCommand = ["snap", haveSnap ? "refresh" : "install"];
  if (revision.length > 0) {
    installCommand.push("--revision", revision);
  } else if (channel.length > 0) {
    installCommand.push("--channel", channel);
  }
  installCommand.push("--classic", name);
  await self.runCommandWithRetry({ command: installCommand, sudo: true });
}

export async function runCommandWithRetry(
  command: Command,
  options?: exec.ExecOptions,
  attempts = 5,
  initialDelayMs = 2000,
  shouldRetry: (error: unknown) => boolean = () => true,
): Promise<number> {
  let delayMs = initialDelayMs;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return options !== undefined
        ? await self.runCommand(command, options)
        : await self.runCommand(command);
    } catch (error) {
      if (
        attempt === attempts ||
        error instanceof CommandUsageError ||
        !shouldRetry(error)
      ) {
        throw error;
      }
      core.warning(
        `Command failed (attempt ${attempt}/${attempts}), retrying in ${delayMs}ms: ${command.command.join(" ")}`,
      );
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      delayMs *= 2;
    }
  }
  throw new Error("Unreachable");
}

export function isTransientSnapdError(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.message.includes("daemon is stopping to wait for socket activation")
  );
}

export class CommandUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CommandUsageError";
  }
}

export async function runCommand(
  command: Command,
  options?: exec.ExecOptions,
): Promise<number> {
  if (command.command.length === 0) {
    throw new CommandUsageError("Command must include an executable.");
  }
  if (!command.sudo && (command.sudoOptions?.length ?? 0) > 0) {
    throw new CommandUsageError(
      "sudoOptions cannot be used unless sudo is enabled.",
    );
  }

  const stderrChunks: Buffer[] = [];
  const callerStderr = options?.listeners?.stderr;
  const execOptions: exec.ExecOptions = {
    ...options,
    ignoreReturnCode: true,
    listeners: {
      ...options?.listeners,
      stderr: (data: Buffer) => {
        stderrChunks.push(data);
        callerStderr?.(data);
      },
    },
  };

  const executable = command.command[0];
  const environment = Object.entries(command.environment ?? {}).map(
    ([key, value]) => `${key}=${value}`,
  );
  const sudoOptions = command.sudoOptions ?? [];
  let execExecutable = executable;
  let execArgs = command.command.slice(1);
  if (command.sudo) {
    execExecutable = "sudo";
    execArgs = [
      ...sudoOptions,
      ...(environment.length > 0 ? ["env", ...environment] : []),
      ...command.command,
    ];
  } else if (environment.length > 0) {
    execExecutable = "env";
    execArgs = [...environment, ...command.command];
  }

  const exitCode = await exec.exec(execExecutable, execArgs, execOptions);

  if (exitCode !== 0 && !options?.ignoreReturnCode) {
    const stderrText = Buffer.concat(stderrChunks).toString().trim();
    let message = `Command '${command.command.join(" ")}' failed with exit code ${exitCode}`;
    if (stderrText.length > 0) {
      message += `:\n${stderrText}`;
    }
    throw new Error(message);
  }

  return exitCode;
}

interface SnapdResponse {
  result: unknown;
}

export async function fetchSnapd(path: string): Promise<SnapdResponse> {
  if (!path.startsWith("/")) {
    throw new Error(`API path must start with a '/', got: ${path}.`);
  }

  return new Promise((resolve, reject) => {
    const request = http.get(
      { socketPath: "/run/snapd.socket", path },
      (response) => {
        const chunks: Buffer[] = [];

        response.on("error", (error) => {
          reject(
            new Error(`Unable to communicate with Snapd: ${error.message}`),
          );
        });

        response.on("data", (chunk: Buffer) => chunks.push(chunk));

        response.on("end", () => {
          let body: unknown;

          try {
            body = JSON.parse(Buffer.concat(chunks).toString());
          } catch (error) {
            reject(
              new Error(
                `Invalid JSON response from Snapd API at ${path}: ${(error as Error).message}`,
              ),
            );
            return;
          }

          if (
            !isRecord(body) ||
            !("result" in body) ||
            response.statusCode !== 200
          ) {
            reject(new Error(`Snapd API request failed for ${path}`));
            return;
          }

          resolve({ result: body.result });
        });
      },
    );

    request.on("error", (error) => {
      reject(new Error(`Unable to communicate with Snapd: ${error.message}`));
    });
  });
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
