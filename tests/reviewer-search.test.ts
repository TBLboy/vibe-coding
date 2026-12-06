import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, writeFile, readFile, rm, realpath, symlink, link } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { diffReviewWorkspace, readReviewFile, searchReviewWorkspace } from "../runtime/opencode/plugins/vibe-v2/reviewer-search.ts";
import { execFileSync } from "node:child_process";

async function fixture(t: {after(fn:()=>Promise<void>):void}) {
  const base=await realpath(await mkdtemp(resolve(tmpdir(),"vibe-review-search-")));
  t.after(()=>rm(base,{recursive:true,force:true}));
  const root=resolve(base,"project"); await mkdir(resolve(root,"src"),{recursive:true});
  await writeFile(resolve(root,"src/consumer.ts"),"function call() {}\ncall();\ncall() // private text not returned\n");
  await writeFile(resolve(root,"src/other.ts"),"not relevant\n");
  return {base,root};
}

test("literal locator finds actual line locations and names without returning file content",async t=>{
  const {root}=await fixture(t);
  const before=await readFile(resolve(root,"src/consumer.ts"));
  const result=await searchReviewWorkspace(root,{kind:"text",query:"call()",scope:"src"});
  assert.deepEqual(result.matches,[1,2,3].map(line=>({path:"src/consumer.ts",line})));
  assert.ok(!JSON.stringify(result).includes("private text"));
  assert.deepEqual((await searchReviewWorkspace(root,{kind:"files",query:"consumer"})).matches,[{path:"src/consumer.ts"}]);
  assert.deepEqual((await searchReviewWorkspace(root,{kind:"text",query:"call.*"})).matches,[]); // not a regex
  assert.deepEqual(await readFile(resolve(root,"src/consumer.ts")),before);
});

test("protected, generated, outside, symlink and hardlink paths cannot become search results",async t=>{
  const {base,root}=await fixture(t); const marker="PROTECTED_MARKER";
  for(const path of [".env",".env.production","src/.npmrc","src/credentials.json","auth.json","src/ID_RSA","server.pem",".git/config","node_modules/pkg/index.ts","secrets/private.txt","src/service-account-a.json"]) {
    const full=resolve(root,path); await mkdir(resolve(full,".."),{recursive:true}); await writeFile(full,marker);
  }
  await writeFile(resolve(base,"outside.txt"),marker); let symlinks=true;
  try { await symlink(resolve(base,"outside.txt"),resolve(root,"src/link.txt"),"file"); await symlink(base,resolve(root,"src/linkdir"),"dir"); }
  catch(e) { if((e as NodeJS.ErrnoException).code!=="EPERM") throw e; symlinks=false; } await link(resolve(base,"outside.txt"),resolve(root,"src/hardlink.txt"));
  await writeFile(resolve(root,"src/binary.txt"),Buffer.from([0,...Buffer.from(marker)]));
  await writeFile(resolve(root,"src/large.txt"),marker+"x".repeat(512*1024));
  const result=await searchReviewWorkspace(root,{kind:"text",query:marker}); assert.deepEqual(result.matches,[]); assert.ok(result.skipped>0);
  for(const scope of (["../outside.txt",resolve(base,"outside.txt"),"src/../.env","src\\link.txt","src/link.txt","src/linkdir",".env",".git","secrets","src/credentials.json","C:/Windows"]).filter(s=>symlinks||!/link(\.txt|dir)$/.test(s))) await assert.rejects(searchReviewWorkspace(root,{kind:"text",query:marker,scope}));
  assert.deepEqual((await searchReviewWorkspace(root,{kind:"files",query:"link"})).matches,[]);
  const artifacts=await searchReviewWorkspace(root,{kind:"artifacts"},undefined,["src/consumer.ts",".env","../outside.txt",".git/config"]);
  assert.deepEqual(artifacts.matches,[{path:"src/consumer.ts"}]); assert.equal(artifacts.skipped,3);
});

test("locator reports bounded partial results, invalid input and cancellation",async t=>{
  const {root}=await fixture(t);
  await writeFile(resolve(root,"src/many.ts"),"line\n".repeat(110));
  const result=await searchReviewWorkspace(root,{kind:"text",query:"line",scope:"src/many.ts"});
  assert.equal(result.matches.length,100); assert.equal(result.truncated,true);
  const inventory=await searchReviewWorkspace(root,{kind:"artifacts"},undefined,Array.from({length:101},(_,i)=>`src/${i}.ts`));
  assert.equal(inventory.matches.length,100); assert.equal(inventory.truncated,true);
  for(const input of [{kind:"shell",query:"git status"},{kind:"text",query:""},{kind:"text",query:"x".repeat(201)},{kind:"text",query:"a\nb"},{kind:"text",query:"call",extra:true}]) await assert.rejects(searchReviewWorkspace(root,input));
  const abort=new AbortController(); abort.abort(); await assert.rejects(searchReviewWorkspace(root,{kind:"text",query:"call"},abort.signal));
});


test("content search authorizes candidates before reading and can narrow artifact inventory",async t=>{
  const {root}=await fixture(t);
  const denied=async (paths:string[])=>{assert.ok(paths.includes("src/consumer.ts")); throw new Error("read denied");};
  // A denied file with NO matching line still requires authorization before scanning it.
  await assert.rejects(searchReviewWorkspace(root,{kind:"text",query:"absent"},undefined,[],denied),/read denied/);
  const paths=["src/consumer.ts","src/other.ts","tests/consumer.test.ts"];
  const inventory=await searchReviewWorkspace(root,{kind:"artifacts",scope:"src",query:"consumer"},undefined,paths);
  assert.deepEqual(inventory.matches,[{path:"src/consumer.ts"}]);
});

test("bounded reviewer reads authorize only the requested artifact and paginate with line numbers", async t => {
  const { root } = await fixture(t);
  await writeFile(resolve(root, "src/consumer.ts"), "one\ntwo\nthree\nfour\n");
  const authorized: string[][] = [];
  const page = await readReviewFile(root, "src/consumer.ts", 1, 2, async paths => authorized.push(paths));
  assert.deepEqual(authorized, [["src/consumer.ts"]]);
  assert.deepEqual(page.lines, ["2: two", "3: three"]);
  assert.equal(page.totalLines, 5);
  assert.equal(page.nextOffset, 3);
  await assert.rejects(readReviewFile(root, "src/other.ts", 0, 2, async () => { throw new Error("should not authorize"); }), /read denied|should not authorize/);
  await assert.rejects(readReviewFile(root, "../outside.ts"), /safe relative/);
  await assert.rejects(readReviewFile(root, ".env"), /safe relative|outside the authorized/);
});

test("reviewer diff is fixed to HEAD and authorized paths", async t => {
  const { root } = await fixture(t);
  await writeFile(resolve(root, "src/consumer.ts"), "changed\n");
  const authorized: string[][] = [];
  const result = await diffReviewWorkspace(root, ["src/consumer.ts"], undefined, 0, 128 * 1024, async paths => authorized.push(paths));
  assert.equal(result.available, false); // fixture is not a Git checkout
  assert.deepEqual(authorized, [["src/consumer.ts"]]);
  await assert.rejects(diffReviewWorkspace(root, ["src/consumer.ts"], "src/other.ts"), /authorized artifact/);
});

test("bounded reviewer reads reject oversized artifacts before loading them", async t => {
  const { root } = await fixture(t);
  await writeFile(resolve(root, "src/large.ts"), "x".repeat(512 * 1024 + 1));
  await assert.rejects(readReviewFile(root, "src/large.ts"), /512 KiB review limit/);
});

test("reviewer diff resolves the declared target repository", async t => {
  const { root } = await fixture(t);
  const repo = resolve(root, "pkg");
  await mkdir(resolve(repo, "src"), { recursive: true });
  await writeFile(resolve(repo, "src/a.ts"), "old\n");
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  git("init", "--quiet"); git("config", "user.email", "review@test.invalid"); git("config", "user.name", "Review Test");
  git("add", "."); git("commit", "--quiet", "-m", "init");
  await writeFile(resolve(repo, "src/a.ts"), "new\n");
  await writeFile(resolve(repo, "src/b.ts"), "added\n");
  const result = await diffReviewWorkspace(root, ["pkg/src/a.ts", "pkg/src/b.ts"], "pkg", 0, 128 * 1024, undefined, ["pkg"]);
  assert.equal(result.available, true);
  assert.equal(result.root, "pkg");
  assert.match(result.text, /^-old$/m);
  assert.match(result.text, /^\+new$/m);
  assert.match(result.text, /^\+added$/m);
});

test("complete target diff rejects an incomplete changed-path inventory", async t => {
  const { root } = await fixture(t);
  const repo = resolve(root, "pkg");
  await mkdir(resolve(repo, "src"), { recursive: true });
  await writeFile(resolve(repo, "src/a.ts"), "old\n");
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  git("init", "--quiet"); git("config", "user.email", "review@test.invalid"); git("config", "user.name", "Review Test");
  git("add", "."); git("commit", "--quiet", "-m", "init");
  await writeFile(resolve(repo, "src/a.ts"), "new\n"); await writeFile(resolve(repo, "src/b.ts"), "added\n");
  await assert.rejects(diffReviewWorkspace(root, ["pkg/src/a.ts"], "pkg", 0, 128 * 1024, undefined, ["pkg"]), /inventory is incomplete/);
});
