import { vi, afterEach, beforeEach, test, expect } from "vitest";
import * as os from "os";
import * as path from "path";
import * as fs from "fs";
import { CraftBuilder, CraftBuilderOptions } from "../src/craft-builder.ts";
import * as tools from "../src/tools.ts";

class TestBuilder extends CraftBuilder {
  toolName = "test-tool";
  artifactOutput = { artifactType: ".charm", outputName: "charms" };
}

function makeBuilder(
  overrides: Partial<CraftBuilderOptions> = {},
): TestBuilder {
  return new TestBuilder({
    projectRoot: ".",
    channel: "stable",
    verbosity: "",
    revision: "",
    ...overrides,
  });
}

function mockSetup(user = "ubuntu") {
  return {
    configureProLXD: vi
      .spyOn(tools, "configureProLXD")
      .mockImplementation(async (): Promise<void> => {}),
    shellUser: vi
      .spyOn(tools, "shellUser")
      .mockImplementation((): string => user),
    execMock: vi
      .spyOn(tools, "runCommand")
      .mockImplementation(async (): Promise<number> => 0),
  };
}

let tempDirs: string[] = [];

function createTempProject(files: string[]): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "craft-builder-test-"));
  tempDirs.push(dir);
  for (const file of files) {
    fs.writeFileSync(path.join(dir, file), "");
  }
  return dir;
}

beforeEach(() => {
  vi.stubEnv("CI", undefined);
  // Craft variables in the developer/CI environment would leak into the argv.
  for (const key of Object.keys(process.env)) {
    if (key.includes("CRAFT_")) {
      vi.stubEnv(key, undefined);
    }
  }
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  tempDirs = [];
});

test("CraftBuilder expands tilde in project root", () => {
  expect(makeBuilder({ projectRoot: "~" }).projectRoot).toBe(os.homedir());
  expect(makeBuilder({ projectRoot: "~/foo/bar" }).projectRoot).toBe(
    path.join(os.homedir(), "foo/bar"),
  );
});

test("CraftBuilder allows empty verbosity", () => {
  expect(() => makeBuilder({ verbosity: "" })).not.toThrow();
});

test("CraftBuilder.pack calls configureProLXD when pro is set", async () => {
  const { configureProLXD } = mockSetup();

  await makeBuilder({ pro: "esm-apps" }).pack();

  expect(configureProLXD).toHaveBeenCalled();
});

test("CraftBuilder.pack does not call configureProLXD when pro is not set", async () => {
  const { configureProLXD } = mockSetup();

  await makeBuilder().pack();

  expect(configureProLXD).not.toHaveBeenCalled();
});

test("CraftBuilder.pack executes the correct base command", async () => {
  const { execMock } = mockSetup();

  await makeBuilder({ projectRoot: "my-dir" }).pack();

  expect(execMock).toHaveBeenCalledWith(
    {
      command: ["test-tool", "pack"],
      environment: {},
      sudo: true,
      sudoOptions: ["--user", "ubuntu"],
    },
    { cwd: "my-dir" },
  );
});

test("CraftBuilder.pack executes test subcommand when runTests is true", async () => {
  const { execMock } = mockSetup();

  await makeBuilder({ projectRoot: "my-dir", runTests: true }).pack();

  expect(execMock).toHaveBeenCalledWith(
    {
      command: ["test-tool", "test"],
      environment: {},
      sudo: true,
      sudoOptions: ["--user", "ubuntu"],
    },
    { cwd: "my-dir" },
  );
});

test("CraftBuilder.pack passes CRAFT_ and tool-prefixed variables", async () => {
  vi.stubEnv("CRAFT_VERBOSITY_LEVEL", "debug");
  vi.stubEnv("TEST-TOOL_BUILD_ENVIRONMENT", "lxd");
  const { execMock } = mockSetup();

  await makeBuilder().pack();

  expect(execMock).toHaveBeenCalledWith(
    {
      command: ["test-tool", "pack"],
      environment: {
        CRAFT_VERBOSITY_LEVEL: "debug",
        "TEST-TOOL_BUILD_ENVIRONMENT": "lxd",
      },
      sudo: true,
      sudoOptions: ["--user", "ubuntu"],
    },
    { cwd: "." },
  );
});

test.each(["true", "", "false"])(
  "CraftBuilder.pack forwards CI=%s without changing its value",
  async (value) => {
    vi.stubEnv("CI", value);
    vi.stubEnv("CI_SECRET", "not-forwarded");
    const { execMock } = mockSetup();

    await makeBuilder({ runTests: true }).pack();

    expect(execMock).toHaveBeenCalledWith(
      {
        command: ["test-tool", "test"],
        environment: { CI: value },
        sudo: true,
        sudoOptions: ["--user", "ubuntu"],
      },
      { cwd: "." },
    );
  },
);

test("CraftBuilder.pack forwards CI to the pack command", async () => {
  vi.stubEnv("CI", "true");
  const { execMock } = mockSetup();

  await makeBuilder().pack();

  expect(execMock).toHaveBeenCalledWith(
    {
      command: ["test-tool", "pack"],
      environment: { CI: "true" },
      sudo: true,
      sudoOptions: ["--user", "ubuntu"],
    },
    { cwd: "." },
  );
});

test("CraftBuilder.pack only matches variables by prefix", async () => {
  // Contains CRAFT_ but neither starts with CRAFT_ nor with the tool prefix.
  vi.stubEnv("MYCRAFT_SECRET", "leak");
  // Tool prefix of another craft.
  vi.stubEnv("SNAPCRAFT_BUILD_ENVIRONMENT", "lxd");
  const { execMock } = mockSetup();

  await makeBuilder().pack();

  expect(execMock).toHaveBeenCalledWith(
    {
      command: ["test-tool", "pack"],
      environment: {},
      sudo: true,
      sudoOptions: ["--user", "ubuntu"],
    },
    { cwd: "." },
  );
});

test("CraftBuilder.pack includes --verbosity flag when verbosity is set", async () => {
  const { execMock } = mockSetup();

  await makeBuilder({ verbosity: "debug" }).pack();

  expect(execMock).toHaveBeenCalledWith(
    expect.objectContaining({
      command: expect.arrayContaining(["--verbosity", "debug"]),
    }),
    expect.anything(),
  );
});

test("CraftBuilder.pack omits --verbosity flag when verbosity is empty", async () => {
  const { execMock } = mockSetup();

  await makeBuilder({ verbosity: "" }).pack();

  expect(execMock).toHaveBeenCalledWith(
    expect.objectContaining({
      command: expect.not.arrayContaining(["--verbosity"]),
    }),
    expect.anything(),
  );
});

test("CraftBuilder.pack includes --pro flag when pro is set", async () => {
  const { execMock } = mockSetup();

  await makeBuilder({ pro: "esm-apps,esm-infra" }).pack();

  expect(execMock).toHaveBeenCalledWith(
    expect.objectContaining({
      command: expect.arrayContaining(["--pro=esm-apps,esm-infra"]),
    }),
    expect.anything(),
  );
});

test("CraftBuilder.pack retries transient snapd failures", async () => {
  vi.useFakeTimers();
  const { execMock } = mockSetup();
  execMock
    .mockRejectedValueOnce(
      new Error(
        "Command 'sudo' failed with exit code 1:\nerror: daemon is stopping to wait for socket activation",
      ),
    )
    .mockResolvedValueOnce(0);

  const promise = makeBuilder().pack();
  await vi.runAllTimersAsync();

  await expect(promise).resolves.toBeUndefined();
  expect(execMock).toHaveBeenCalledTimes(2);
});

test("CraftBuilder.pack does not retry unrelated failures", async () => {
  const { execMock } = mockSetup();
  execMock.mockRejectedValueOnce(new Error("build failed"));

  await expect(makeBuilder().pack()).rejects.toThrow("build failed");
  expect(execMock).toHaveBeenCalledTimes(1);
});

test("CraftBuilder.findArtifacts returns all matching files", async () => {
  const tempDir = createTempProject(["a.charm", "b.charm", "readme.txt"]);

  await expect(
    makeBuilder({ projectRoot: tempDir }).findArtifacts(".charm"),
  ).resolves.toEqual([
    path.join(tempDir, "a.charm"),
    path.join(tempDir, "b.charm"),
  ]);
});

test("CraftBuilder.findArtifacts returns matching files in a deterministic order", async () => {
  const tempDir = createTempProject([
    "z-last.charm",
    "a-first.charm",
    "readme.txt",
  ]);

  await expect(
    makeBuilder({ projectRoot: tempDir }).findArtifacts(".charm"),
  ).resolves.toEqual([
    path.join(tempDir, "a-first.charm"),
    path.join(tempDir, "z-last.charm"),
  ]);
});
