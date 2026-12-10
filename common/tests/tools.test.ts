import { vi, afterEach, test, expect } from "vitest";
import * as fs from "fs";
import * as core from "@actions/core";
import * as exec from "@actions/exec";
import * as tools from "../src/tools.ts";
import * as http from "node:http";
import { Readable } from "node:stream";

vi.mock("node:http", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:http")>()),
  get: vi.fn(),
}));

vi.mock("@actions/exec", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@actions/exec")>()),
  exec: vi.fn(),
}));

vi.mock("@actions/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@actions/core")>()),
  info: vi.fn(),
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

test("ensureSnapd installs snapd if needed", async () => {
  const accessMock = vi
    .spyOn(fs.promises, "access")
    .mockImplementation(async (): Promise<void> => {
      throw new Error("not found");
    });
  const statMock = vi
    .spyOn(fs.promises, "stat")
    .mockImplementation(async (): Promise<fs.Stats> => {
      return { uid: 0, gid: 0 } as unknown as fs.Stats;
    });
  const execMock = vi
    .spyOn(tools, "runCommand")
    .mockImplementation(async (): Promise<number> => {
      return 0;
    });

  await tools.ensureSnapd();

  expect(accessMock).toHaveBeenCalled();
  expect(statMock).toHaveBeenCalled();
  expect(execMock).toHaveBeenNthCalledWith(1, [
    "sudo",
    "apt-get",
    "update",
    "-q",
  ]);
  expect(execMock).toHaveBeenNthCalledWith(2, [
    "sudo",
    "apt-get",
    "install",
    "-qy",
    "snapd",
  ]);
});

test("ensureSnapd is a no-op if snapd is installed", async () => {
  const accessMock = vi
    .spyOn(fs.promises, "access")
    .mockImplementation(async (): Promise<void> => {});
  const statMock = vi
    .spyOn(fs.promises, "stat")
    .mockImplementation(async (): Promise<fs.Stats> => {
      return { uid: 0, gid: 0 } as unknown as fs.Stats;
    });
  const execMock = vi
    .spyOn(tools, "runCommand")
    .mockImplementation(async (): Promise<number> => {
      return 0;
    });

  await tools.ensureSnapd();

  expect(accessMock).toHaveBeenCalled();
  expect(statMock).toHaveBeenCalled();
  expect(execMock).not.toHaveBeenCalled();
});

test("ensureSnapd fixes permissions on the root directory", async () => {
  const accessMock = vi
    .spyOn(fs.promises, "access")
    .mockImplementation(async (): Promise<void> => {});
  const statMock = vi
    .spyOn(fs.promises, "stat")
    .mockImplementation(async (): Promise<fs.Stats> => {
      return { uid: 500, gid: 0 } as unknown as fs.Stats;
    });
  const execMock = vi
    .spyOn(tools, "runCommand")
    .mockImplementation(async (): Promise<number> => 0);

  await tools.ensureSnapd();

  expect(accessMock).toHaveBeenCalled();
  expect(statMock).toHaveBeenCalled();
  expect(execMock).toHaveBeenCalledWith(["sudo", "chown", "root:root", "/"]);
});

test("ensureLXD installs the snap version of LXD if needed", async () => {
  const accessMock = vi
    .spyOn(fs.promises, "access")
    .mockImplementation(async (): Promise<void> => {
      throw new Error("not found");
    });
  const execMock = vi
    .spyOn(tools, "runCommand")
    .mockImplementation(async (command: string[]): Promise<number> => {
      if (command?.[2] === "storage") return 1;
      return 0;
    });

  await tools.ensureLXD("5.21/stable");

  expect(accessMock).toHaveBeenCalled();
  expect(execMock).toHaveBeenNthCalledWith(1, [
    "sudo",
    "snap",
    "install",
    "lxd",
    "--channel",
    "5.21/stable",
    "--cohort",
    "+",
  ]);
  expect(execMock).toHaveBeenNthCalledWith(2, [
    "sudo",
    "snap",
    "set",
    "lxd",
    "daemon.group=adm",
  ]);
  expect(execMock).toHaveBeenNthCalledWith(4, [
    "sudo",
    "lxd",
    "init",
    "--auto",
  ]);
});

test("ensureLXD installs from the requested channel", async () => {
  vi.spyOn(fs.promises, "access").mockImplementation(
    async (): Promise<void> => {
      throw new Error("not found");
    },
  );
  const execMock = vi
    .spyOn(tools, "runCommand")
    .mockImplementation(async (): Promise<number> => 0);

  await tools.ensureLXD("latest/edge");

  expect(execMock).toHaveBeenCalledWith([
    "sudo",
    "snap",
    "install",
    "lxd",
    "--channel",
    "latest/edge",
    "--cohort",
    "+",
  ]);
});

test("ensureLXD omits --channel when the channel is empty", async () => {
  vi.spyOn(fs.promises, "access").mockImplementation(
    async (): Promise<void> => {
      throw new Error("not found");
    },
  );
  const execMock = vi
    .spyOn(tools, "runCommand")
    .mockImplementation(async (): Promise<number> => 0);

  await tools.ensureLXD("");

  expect(execMock).toHaveBeenCalledWith([
    "sudo",
    "snap",
    "install",
    "lxd",
    "--cohort",
    "+",
  ]);
});

test("configureProLXD configures lxd_guest_attach", async () => {
  const execMock = vi
    .spyOn(tools, "runCommand")
    .mockImplementation(async (): Promise<number> => 0);

  await tools.configureProLXD();

  expect(execMock).toHaveBeenNthCalledWith(1, [
    "sudo",
    "pro",
    "config",
    "set",
    "lxd_guest_attach=available",
  ]);
  expect(execMock).toHaveBeenNthCalledWith(2, [
    "sudo",
    "snap",
    "restart",
    "lxd",
  ]);
});

test("ensureLXD removes the apt version of LXD", async () => {
  const accessMock = vi
    .spyOn(fs.promises, "access")
    .mockImplementation(async (): Promise<void> => {
      return;
    });
  const execMock = vi
    .spyOn(tools, "runCommand")
    .mockImplementation(async (): Promise<number> => 0);

  await tools.ensureLXD("5.21/stable");

  expect(accessMock).toHaveBeenCalled();
  expect(execMock).toHaveBeenNthCalledWith(1, [
    "sudo",
    "apt-get",
    "remove",
    "-qy",
    "lxd",
    "lxd-client",
  ]);
});

test("ensureLXD is not refreshed if LXD is installed", async () => {
  const accessMock = vi
    .spyOn(fs.promises, "access")
    .mockImplementation(async (filename: fs.PathLike): Promise<void> => {
      if (filename === "/snap/bin/lxd") {
        return;
      }
      throw new Error("not found");
    });
  const execMock = vi
    .spyOn(tools, "runCommand")
    .mockImplementation(async (): Promise<number> => 0);

  await tools.ensureLXD("5.21/stable");

  expect(accessMock).toHaveBeenCalled();
  expect(execMock).not.toHaveBeenNthCalledWith(3, [
    "sudo",
    "snap",
    "install",
    "lxd",
    "--channel",
    "5.21/stable",
    "--cohort",
    "+",
  ]);
});

test('ensureLXD still calls "lxd init" if LXD is installed', async () => {
  const accessMock = vi
    .spyOn(fs.promises, "access")
    .mockImplementation(async (filename: fs.PathLike): Promise<void> => {
      if (filename === "/snap/bin/lxd") {
        return;
      }
      throw new Error("not found");
    });
  const execMock = vi
    .spyOn(tools, "runCommand")
    .mockImplementation(async (command: string[]): Promise<number> => {
      if (command?.[2] === "storage") return 1;
      return 0;
    });

  await tools.ensureLXD("5.21/stable");

  expect(accessMock).toHaveBeenCalled();
  expect(execMock).toHaveBeenNthCalledWith(1, [
    "sudo",
    "snap",
    "set",
    "lxd",
    "daemon.group=adm",
  ]);
  expect(execMock).toHaveBeenNthCalledWith(3, [
    "sudo",
    "lxd",
    "init",
    "--auto",
  ]);
});

test("ensureLXD skips lxd init if already initialized", async () => {
  vi.spyOn(fs.promises, "access").mockImplementation(
    async (): Promise<void> => {
      throw new Error("not found");
    },
  );
  const execMock = vi
    .spyOn(tools, "runCommand")
    .mockImplementation(async (): Promise<number> => 0);

  await tools.ensureLXD("5.21/stable");

  expect(execMock).not.toHaveBeenCalledWith(["sudo", "lxd", "init", "--auto"]);
});

test("ensureCraftTool installs a craft tool if needed", async () => {
  const accessMock = vi
    .spyOn(fs.promises, "access")
    .mockImplementation(async (): Promise<void> => {
      throw new Error("not found");
    });
  const execMock = vi
    .spyOn(tools, "runCommand")
    .mockImplementation(async (): Promise<number> => 0);

  await tools.ensureCraftTool("rockcraft", "edge", "");

  expect(accessMock).toHaveBeenCalled();
  expect(execMock).toHaveBeenNthCalledWith(1, [
    "sudo",
    "snap",
    "install",
    "--channel",
    "edge",
    "--classic",
    "rockcraft",
  ]);

  await tools.ensureCraftTool("snapcraft", "stable", "1234");

  expect(accessMock).toHaveBeenCalled();
  expect(execMock).toHaveBeenNthCalledWith(2, [
    "sudo",
    "snap",
    "install",
    "--revision",
    "1234",
    "--classic",
    "snapcraft",
  ]);
});

test("ensureCraftTool omits --channel when the channel is empty", async () => {
  vi.spyOn(fs.promises, "access").mockImplementation(
    async (): Promise<void> => {
      throw new Error("not found");
    },
  );
  const execMock = vi
    .spyOn(tools, "runCommand")
    .mockImplementation(async (): Promise<number> => 0);

  await tools.ensureCraftTool("rockcraft", "", "");

  expect(execMock).toHaveBeenCalledWith([
    "sudo",
    "snap",
    "install",
    "--classic",
    "rockcraft",
  ]);
});

test("ensureCraftTool refreshes if the tool is already installed", async () => {
  const accessMock = vi
    .spyOn(fs.promises, "access")
    .mockImplementation(async (): Promise<void> => {
      return;
    });
  const execMock = vi
    .spyOn(tools, "runCommand")
    .mockImplementation(async (): Promise<number> => 0);

  await tools.ensureCraftTool("rockcraft", "edge", "");

  expect(accessMock).toHaveBeenCalled();
  expect(execMock).toHaveBeenNthCalledWith(1, [
    "sudo",
    "snap",
    "refresh",
    "--channel",
    "edge",
    "--classic",
    "rockcraft",
  ]);
});

test("ensureLXDNetwork sets up iptables and warns about Docker", async () => {
  const infoMock = vi.mocked(core.info);

  const execMock = vi
    .spyOn(tools, "runCommand")
    .mockImplementation(async (command: string[]): Promise<number> => {
      if (command != undefined && command[2] == "moby-runc") {
        return 0;
      } else {
        return 1;
      }
    });

  await tools.ensureLXDNetwork();

  expect(infoMock).toHaveBeenCalledWith(
    "Installed docker related packages might interfere with LXD networking: moby-runc",
  );
  expect(execMock).toHaveBeenNthCalledWith(1, ["dpkg", "-l", "moby-buildx"], {
    ignoreReturnCode: true,
    silent: true,
  });
  expect(execMock).toHaveBeenNthCalledWith(2, ["dpkg", "-l", "moby-engine"], {
    ignoreReturnCode: true,
    silent: true,
  });
  expect(execMock).toHaveBeenNthCalledWith(3, ["dpkg", "-l", "moby-cli"], {
    ignoreReturnCode: true,
    silent: true,
  });
  expect(execMock).toHaveBeenNthCalledWith(4, ["dpkg", "-l", "moby-compose"], {
    ignoreReturnCode: true,
    silent: true,
  });
  expect(execMock).toHaveBeenNthCalledWith(
    5,
    ["dpkg", "-l", "moby-containerd"],
    { ignoreReturnCode: true, silent: true },
  );
  expect(execMock).toHaveBeenNthCalledWith(6, ["dpkg", "-l", "moby-runc"], {
    ignoreReturnCode: true,
    silent: true,
  });
  expect(execMock).toHaveBeenNthCalledWith(7, [
    "sudo",
    "iptables",
    "-P",
    "FORWARD",
    "ACCEPT",
  ]);
});

test("ensureLXDNetwork sets up iptables and warns only about installed packages", async () => {
  const infoMock = vi.mocked(core.info);
  const execMock = vi
    .spyOn(tools, "runCommand")
    .mockImplementation(async (): Promise<number> => 0);

  await tools.ensureLXDNetwork();

  expect(infoMock).toHaveBeenCalledWith(
    "Installed docker related packages might interfere with LXD networking: " +
      "moby-buildx,moby-engine,moby-cli,moby-compose,moby-containerd,moby-runc",
  );
  expect(execMock).toHaveBeenNthCalledWith(1, ["dpkg", "-l", "moby-buildx"], {
    ignoreReturnCode: true,
    silent: true,
  });
  expect(execMock).toHaveBeenNthCalledWith(2, ["dpkg", "-l", "moby-engine"], {
    ignoreReturnCode: true,
    silent: true,
  });
  expect(execMock).toHaveBeenNthCalledWith(3, ["dpkg", "-l", "moby-cli"], {
    ignoreReturnCode: true,
    silent: true,
  });
  expect(execMock).toHaveBeenNthCalledWith(4, ["dpkg", "-l", "moby-compose"], {
    ignoreReturnCode: true,
    silent: true,
  });
  expect(execMock).toHaveBeenNthCalledWith(
    5,
    ["dpkg", "-l", "moby-containerd"],
    { ignoreReturnCode: true, silent: true },
  );
  expect(execMock).toHaveBeenNthCalledWith(6, ["dpkg", "-l", "moby-runc"], {
    ignoreReturnCode: true,
    silent: true,
  });
  expect(execMock).toHaveBeenNthCalledWith(7, [
    "sudo",
    "iptables",
    "-P",
    "FORWARD",
    "ACCEPT",
  ]);
});

test("haveSubcommand returns true if the subcommand is available", async () => {
  const execMock = vi
    .spyOn(tools, "runCommand")
    .mockImplementation(async (): Promise<number> => 0);

  await expect(tools.haveSubcommand("rockcraft", "test")).resolves.toBe(true);
  expect(execMock).toHaveBeenCalledWith(["rockcraft", "test", "-h"], {
    ignoreReturnCode: true,
  });
});

test("haveSubcommand returns false if the subcommand is not available", async () => {
  vi.spyOn(tools, "runCommand").mockImplementation(
    async (): Promise<number> => 1,
  );

  await expect(tools.haveSubcommand("rockcraft", "test")).resolves.toBe(false);
});

/* Constructs a mock HTTP response with a given body and status code. */
function mockSnapdResponse(body: string, statusCode = 200): void {
  vi.mocked(http.get).mockImplementation(
    (_options: unknown, callback?: unknown) => {
      const response = Object.assign(Readable.from([Buffer.from(body)]), {
        statusCode,
      });

      (callback as (response: http.IncomingMessage) => void)(
        response as http.IncomingMessage,
      );

      return { on: vi.fn() } as unknown as http.ClientRequest;
    },
  );
}

test("fetchSnapd returns a successful result", async () => {
  const expected = { result: { revision: "123" } };
  mockSnapdResponse(JSON.stringify(expected));

  await expect(tools.fetchSnapd("/v2/snaps/snapcraft")).resolves.toEqual(
    expected,
  );
});

test("fetchSnapd rejects paths without a leading slash", async () => {
  await expect(tools.fetchSnapd("v2/snaps/snapcraft")).rejects.toThrow(
    "API path must start with a '/'",
  );

  expect(http.get).not.toHaveBeenCalled();
});

test("fetchSnapd rejects invalid JSON", async () => {
  mockSnapdResponse("not JSON");

  await expect(tools.fetchSnapd("/v2/snaps/snapcraft")).rejects.toThrow(
    "Invalid JSON response from Snapd API at /v2/snaps/snapcraft",
  );
});

test("fetchSnapd rejects unsuccessful HTTP responses", async () => {
  mockSnapdResponse(JSON.stringify({ result: {} }), 404);

  await expect(tools.fetchSnapd("/v2/snaps/snapcraft")).rejects.toThrow(
    "Snapd API request failed for /v2/snaps/snapcraft",
  );
});

test("fetchSnapd rejects responses without a result", async () => {
  mockSnapdResponse(JSON.stringify({ wee: "snaw" }));

  await expect(tools.fetchSnapd("/v2/snaps/snapcraft")).rejects.toThrow(
    "Snapd API request failed for /v2/snaps/snapcraft",
  );
});

test("runCommandWithRetry retries transient failures", async () => {
  vi.useFakeTimers();
  const warnMock = vi.spyOn(core, "warning").mockImplementation(() => {});
  const execMock = vi
    .spyOn(tools, "runCommand")
    .mockRejectedValueOnce(new Error("transient"))
    .mockResolvedValueOnce(0);

  const promise = tools.runCommandWithRetry(["sudo", "snap", "install", "lxd"]);
  await vi.runAllTimersAsync();
  await expect(promise).resolves.toBe(0);

  expect(execMock).toHaveBeenCalledTimes(2);
  expect(warnMock).toHaveBeenCalledTimes(1);
  vi.useRealTimers();
});

test("runCommandWithRetry does not retry errors rejected by the predicate", async () => {
  vi.useFakeTimers();
  const execMock = vi
    .spyOn(tools, "runCommand")
    .mockRejectedValue(new Error("permanent failure"));

  const promise = tools.runCommandWithRetry(
    ["sudo", "snapcraft", "pack"],
    undefined,
    5,
    2000,
    () => false,
  );

  await expect(promise).rejects.toThrow("permanent failure");
  expect(execMock).toHaveBeenCalledTimes(1);
  vi.useRealTimers();
});

test("isTransientSnapdError identifies the snapd socket activation error", () => {
  expect(
    tools.isTransientSnapdError(
      new Error(
        "Command 'sudo' failed with exit code 1:\nerror: daemon is stopping to wait for socket activation",
      ),
    ),
  ).toBe(true);
  expect(tools.isTransientSnapdError(new Error("build failed"))).toBe(false);
  expect(tools.isTransientSnapdError("daemon is stopping")).toBe(false);
});

test("isRecord identifies non-null objects", () => {
  expect(tools.isRecord({})).toBe(true);
  expect(tools.isRecord({ one: "two" })).toBe(true);
  expect(tools.isRecord(null)).toBe(false);
  expect(tools.isRecord("boop")).toBe(false);
});

// runCommand

test("runCommand returns the exit code on success", async () => {
  vi.mocked(exec.exec).mockResolvedValue(0);

  await expect(tools.runCommand(["sudo", "snap", "list"])).resolves.toBe(0);

  expect(exec.exec).toHaveBeenCalledWith(
    "sudo",
    ["snap", "list"],
    expect.objectContaining({ ignoreReturnCode: true }),
  );
});

test("runCommand throws with captured stderr when the command fails", async () => {
  vi.mocked(exec.exec).mockImplementation(
    async (_cmd, _args, options?: exec.ExecOptions) => {
      options?.listeners?.stderr?.(
        Buffer.from("error: cannot perform the following tasks:\n"),
      );
      options?.listeners?.stderr?.(
        Buffer.from("- Fetch and check assertions: net/http: timeout\n"),
      );
      return 1;
    },
  );

  await expect(
    tools.runCommand(["sudo", "snap", "install", "lxd"]),
  ).rejects.toThrow(
    /Command 'sudo' failed with exit code 1:[\s\S]*net\/http: timeout/,
  );
});

test("runCommand throws even when stderr is empty", async () => {
  vi.mocked(exec.exec).mockResolvedValue(2);

  await expect(
    tools.runCommand(["sudo", "snap", "refresh", "rockcraft"]),
  ).rejects.toThrow("Command 'sudo' failed with exit code 2");
});

test("runCommand returns the exit code without throwing when ignoreReturnCode is true", async () => {
  vi.mocked(exec.exec).mockResolvedValue(1);

  await expect(
    tools.runCommand(["sudo", "lxc", "storage", "show", "default"], {
      ignoreReturnCode: true,
      silent: true,
    }),
  ).resolves.toBe(1);
});

test("runCommand preserves caller-provided stderr listeners", async () => {
  const callerChunks: Buffer[] = [];
  const callerStderr = (data: Buffer): void => {
    callerChunks.push(data);
  };
  vi.mocked(exec.exec).mockImplementation(
    async (_cmd, _args, options?: exec.ExecOptions) => {
      options?.listeners?.stderr?.(Buffer.from("captured\n"));
      return 1;
    },
  );

  await expect(
    tools.runCommand(["sudo", "snap", "install", "lxd"], {
      listeners: { stderr: callerStderr },
    }),
  ).rejects.toThrow(/captured/);

  expect(callerChunks.map((c) => c.toString()).join("")).toBe("captured\n");
});

test("runCommand only includes the program name in error messages", async () => {
  vi.mocked(exec.exec).mockResolvedValue(1);

  let thrown: Error | undefined;
  try {
    await tools.runCommand([
      "sudo",
      "--user",
      "runner",
      "env",
      "CI=true",
      "SNAPCRAFT_STORE_AUTH=supersecretvalue",
      "snapcraft",
      "pack",
    ]);
  } catch (error) {
    thrown = error as Error;
  }

  expect(thrown?.message).toBe("Command 'sudo' failed with exit code 1");
  for (const leak of [
    "runner",
    "CI=true",
    "SNAPCRAFT_STORE_AUTH",
    "supersecretvalue",
    "snapcraft",
  ]) {
    expect(thrown?.message).not.toContain(leak);
  }
});
