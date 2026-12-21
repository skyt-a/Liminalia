import { execFileSync } from "node:child_process";
import { expect, it, vi } from "vitest";
import { signWindowsFile } from "../src/sign/windows.ts";

vi.mock("node:child_process", () => ({ execFileSync: vi.fn() }));

it("Windows 署名は標準入力でパスワードを渡し、引数、子プロセスの環境、例外に残さない", () => {
  const password = "署名 ' $() & 特殊文字";
  const signer = { kind: "signtool", tool: "signtool.exe", pfx: "cert.pfx", passwordEnv: "MY_PW", timestamp: "https://ts.example" } as const;
  const options = { name: "作品", env: { MY_PW: password, Path: "bin" } };
  const exec = vi.mocked(execFileSync);
  signWindowsFile(signer, "app.exe", options);
  const [cmd, args, o] = exec.mock.calls[0]!;
  expect(cmd).toMatch(/powershell\.exe$/i);
  expect(JSON.stringify(args)).not.toContain(password);
  expect(o?.env).toEqual({ Path: "bin" });
  const script = Buffer.from(String(args?.at(-1)), "base64").toString("utf16le");
  expect(script).not.toContain(password);
  expect(script).toContain("X509Certificate2Collection");
  expect(script).toContain("$store.AddRange($certs)");
  expect(script).toContain("$keys.Count -ne 1");
  expect(script).toContain("/sha1 $leaf.Thumbprint");
  expect(script).toMatch(/finally\s*\{[\s\S]*Remove-Item -LiteralPath \$path -DeleteKey[\s\S]*CertUnregisterSystemStore\(\$name/);
  const request = JSON.parse(Buffer.from(String(o?.input), "base64").toString("utf8"));
  expect(request.password).toBe(password);
  expect(request.args).not.toContain("/p");
  expect(request.args).not.toContain(password);
  exec.mockImplementationOnce(() => { throw Object.assign(new Error(password), { status: 1 }); });
  expect(() => signWindowsFile(signer, "app.exe", options)).toThrow(/^SignTool failed \(exit 1\)$/);
});
