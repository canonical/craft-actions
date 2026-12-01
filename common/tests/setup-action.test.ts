import { vi, afterEach, beforeEach, test, expect } from "vitest";
import * as core from "@actions/core";
import * as tools from "../src/tools.ts";
import * as path from "node:path";
import * as os from "node:os";
import * as fs from "node:fs";
import {
  readBaseInputs,
  runSetupAction,
  getSnapRevision,
} from "../src/setup-action.ts";

vi.mock("@actions/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@actions/core")>()),
  startGroup: vi.fn(),
  endGroup: vi.fn(),
  setFailed: vi.fn(),
}));

let tempOutputPath: string;
let exitSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  tempOutputPath = path.join(os.tmpdir(), "github_output_test_setup");
  fs.writeFileSync(tempOutputPath, "");
  vi.stubEnv("GITHUB_OUTPUT", tempOutputPath);
  exitSpy = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
    throw new Error(`process.exit(${code ?? "undefined"})`);
  }) as never);
});

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  if (fs.existsSync(tempOutputPath)) {
    fs.unlinkSync(tempOutputPath);
  }
});

function assertOutput(real: string, expected: [string, string]): void {
  const [key, value] = expected;
  const escapedValue = value.replace(/\./g, "\\.");
  const regex = new RegExp(
    `${key}<<gh[a]?delimiter_.*\n${escapedValue}\ngh[a]?delimiter_.*`,
  );
  expect(real).toMatch(regex);
}

function mockInputs(inputs: Record<string, string>) {
  for (const [key, value] of Object.entries(inputs)) {
    vi.stubEnv(`INPUT_${key.toUpperCase()}`, value);
  }
}

function mockToolFunctions() {
  return {
    ensureSnapd: vi
      .spyOn(tools, "ensureSnapd")
      .mockImplementation(async (): Promise<void> => {}),
    ensureLXD: vi
      .spyOn(tools, "ensureLXD")
      .mockImplementation(async (): Promise<void> => {}),
    ensureCraftTool: vi
      .spyOn(tools, "ensureCraftTool")
      .mockImplementation(async (): Promise<void> => {}),
  };
}

function mockSnapdRevision(revision: string): void {
  vi.spyOn(tools, "fetchSnapd").mockResolvedValue({ result: { revision } });
}

// readBaseInputs

test("readBaseInputs reads channel input", () => {
  mockInputs({ channel: "edge" });

  expect(readBaseInputs()).toMatchObject({ channel: "edge" });
});

test("readBaseInputs defaults channel to an empty string when unset", () => {
  mockInputs({});

  expect(readBaseInputs()).toMatchObject({ channel: "" });
});

test("readBaseInputs reads revision input", () => {
  mockInputs({ revision: "42" });

  expect(readBaseInputs()).toMatchObject({ revision: "42" });
});

test("readBaseInputs reads lxd-channel input", () => {
  mockInputs({ "lxd-channel": "latest/edge" });

  expect(readBaseInputs()).toMatchObject({ lxdChannel: "latest/edge" });
});

test("readBaseInputs defaults lxd-channel to an empty string when unset", () => {
  mockInputs({});

  expect(readBaseInputs()).toMatchObject({ lxdChannel: "" });
});

// runSetupAction

test("runSetupAction calls ensureSnapd, ensureLXD, and ensureCraftTool", async () => {
  mockInputs({ channel: "stable", "lxd-channel": "5.21/stable", revision: "" });
  mockSnapdRevision("123");
  const { ensureSnapd, ensureLXD, ensureCraftTool } = mockToolFunctions();

  await runSetupAction("rockcraft");

  expect(ensureSnapd).toHaveBeenCalled();
  expect(ensureLXD).toHaveBeenCalledWith("5.21/stable");
  expect(ensureCraftTool).toHaveBeenCalledWith("rockcraft", "stable", "");
});

test("runSetupAction passes an empty channel to ensureCraftTool", async () => {
  mockInputs({});
  mockSnapdRevision("123");
  const { ensureCraftTool } = mockToolFunctions();

  await runSetupAction("rockcraft");

  expect(ensureCraftTool).toHaveBeenCalledWith("rockcraft", "", "");
});

test("runSetupAction passes an empty lxd-channel to ensureLXD", async () => {
  mockInputs({});
  mockSnapdRevision("123");
  const { ensureLXD } = mockToolFunctions();

  await runSetupAction("rockcraft");

  expect(ensureLXD).toHaveBeenCalledWith("");
});

test("runSetupAction passes lxd-channel to ensureLXD", async () => {
  mockInputs({ "lxd-channel": "latest/edge" });
  mockSnapdRevision("123");
  const { ensureLXD } = mockToolFunctions();

  await runSetupAction("rockcraft");

  expect(ensureLXD).toHaveBeenCalledWith("latest/edge");
});

test("runSetupAction sets lxd-revision and tool revision outputs", async () => {
  mockInputs({});
  mockSnapdRevision("123");
  mockToolFunctions();

  await runSetupAction("rockcraft");

  const realOutput = fs.readFileSync(tempOutputPath, "utf8");
  assertOutput(realOutput, ["lxd-revision", "123"]);
  assertOutput(realOutput, ["rockcraft-revision", "123"]);
});

test("runSetupAction calls setFailed on error", async () => {
  mockInputs({});
  const setFailed = vi.mocked(core.setFailed);
  mockToolFunctions();
  vi.spyOn(tools, "ensureSnapd").mockImplementation(async () => {
    throw new Error("snapd failed");
  });

  await expect(runSetupAction("rockcraft")).rejects.toThrow("process.exit(1)");

  expect(setFailed).toHaveBeenCalledWith("snapd failed");
  expect(exitSpy).toHaveBeenCalledWith(1);
});

test("runSetupAction calls endGroup even on error", async () => {
  mockInputs({});
  const endGroup = vi.mocked(core.endGroup);
  mockToolFunctions();
  vi.spyOn(tools, "ensureSnapd").mockImplementation(async () => {
    throw new Error("snapd failed");
  });

  await expect(runSetupAction("rockcraft")).rejects.toThrow("process.exit(1)");

  expect(endGroup).toHaveBeenCalled();
});

test("runSetupAction exits cleanly with a rich error from ensureLXD", async () => {
  mockInputs({});
  const setFailed = vi.mocked(core.setFailed);
  mockToolFunctions();
  vi.spyOn(tools, "ensureLXD").mockImplementation(async () => {
    throw new Error(
      "Command 'sudo snap install lxd' failed with exit code 1:\n" +
        "error: cannot perform the following tasks:\n" +
        '- Fetch and check assertions for snap "core26": net/http: timeout',
    );
  });

  await expect(runSetupAction("rockcraft")).rejects.toThrow("process.exit(1)");

  expect(setFailed).toHaveBeenCalledWith(
    expect.stringContaining("net/http: timeout"),
  );
});

// getSnapRevision

test("getSnapRevision returns the revision from Snapd", async () => {
  mockSnapdRevision("4813");

  await expect(getSnapRevision("rockcraft")).resolves.toBe("4813");
});

test("getSnapRevision rejects when Snapd omits the revision", async () => {
  vi.spyOn(tools, "fetchSnapd").mockResolvedValue({ result: {} });

  await expect(getSnapRevision("rockcraft")).rejects.toThrow(
    "Unable to locate installation of snap rockcraft.",
  );
});

test("getSnapRevision propagates Snapd communication errors", async () => {
  vi.spyOn(tools, "fetchSnapd").mockRejectedValue(
    new Error("Unable to communicate with Snapd: ENOENT"),
  );

  await expect(getSnapRevision("rockcraft")).rejects.toThrow(
    "Unable to communicate with Snapd: ENOENT",
  );
});
