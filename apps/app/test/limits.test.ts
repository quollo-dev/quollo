import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { Issue } from "../src/shared/model";
import { MAX_WORKSPACES_PER_USER, createWorkspace, upsertUser } from "../src/worker/directory";
import { TokenBucket, clientIp } from "../src/worker/limits";
import { actor, uniqueName, workspace } from "./helpers";

const from = (ip: string) =>
  clientIp(new Request("https://quollo.test", { headers: { "cf-connecting-ip": ip } }));

describe("clientIp", () => {
  it("keys IPv4 by address", () => {
    expect(from("203.0.113.7")).toBe("203.0.113.7");
  });

  it("keys IPv6 by its /64, however it is written", () => {
    const key = "2001:db8:0:1::/64";
    expect(from("2001:db8:0:1::1")).toBe(key);
    expect(from("2001:0DB8:0000:0001:ffff:1:2:3")).toBe(key);
    expect(from("2001:db8::1:aaaa:bbbb:cccc:dddd")).toBe("2001:db8:0:1::/64");
    expect(from("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(from("::1")).toBe("0:0:0:0::/64");
    expect(from("2001:db8:0:2::1")).not.toBe(key);
  });
});

describe("TokenBucket", () => {
  it("allows a burst, then refills over time", () => {
    const bucket = new TokenBucket(3, 1, 0);
    expect([bucket.take(0), bucket.take(0), bucket.take(0), bucket.take(0)]).toEqual([
      true,
      true,
      true,
      false,
    ]);
    expect(bucket.take(500)).toBe(false);
    expect(bucket.take(1000)).toBe(true);
    // Never more than the capacity, however long it idles.
    expect([1, 2, 3, 4].map(() => bucket.take(60_000))).toEqual([true, true, true, false]);
  });
});

describe("workspace limits", () => {
  it("ignores search input past its bounds", async () => {
    const { stub } = await workspace();
    const query = Array.from({ length: 10_000 }, (_, i) => `word${i}`).join(" ");
    expect((await stub.run(actor(), { op: "search", query })) as Issue[]).toEqual([]);
  });

  it("caps the workspaces one user can create", async () => {
    const user = await upsertUser(env.DIRECTORY, {
      provider: "dev",
      subject: uniqueName("creator"),
      name: "Creator",
      avatarUrl: null,
    });
    const create = () =>
      createWorkspace(env.DIRECTORY, user.id, { slug: uniqueName("cap"), name: "Cap" });
    for (let i = 0; i < MAX_WORKSPACES_PER_USER; i++) await create();
    await expect(create()).rejects.toThrow(`up to ${MAX_WORKSPACES_PER_USER} workspaces`);
  });
});
