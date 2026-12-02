import { describe, expect, it } from "vitest";
import { parseDeepLink, validateRequestedApp } from "../deepLink";

describe("board launch links", () => {
  it("accepts a single board endpoint and declared App ID", () => {
    expect(parseDeepLink("kria-remote://connect?backend=http%3A%2F%2F192.168.50.144%3A8080&app=FMC01-PAM"))
      .toEqual({ backendUrl: "http://192.168.50.144:8080", appId: "FMC01-PAM" });
  });
  it("accepts an IPv6 endpoint and a missing optional App ID", () => {
    expect(parseDeepLink("kria-remote://connect?backend=http%3A%2F%2F%5Bfe80%3A%3A1%5D%3A8080"))
      .toEqual({ backendUrl: "http://[fe80::1]:8080", appId: null });
  });
  it.each([
    "https://connect?backend=http%3A%2F%2Fboard%3A8080",
    "kria-remote://wrong?backend=http%3A%2F%2Fboard%3A8080",
    "kria-remote://connect/path?backend=http%3A%2F%2Fboard%3A8080",
    "kria-remote://connect?backend=http%3A%2F%2Fboard%3A8080&backend=http%3A%2F%2Fevil",
    "kria-remote://connect?backend=http%3A%2F%2Fboard%3A8080&update=https%3A%2F%2Fevil",
    "kria-remote://connect?backend=http%3A%2F%2Fuser%3Apass%40board%3A8080",
    "kria-remote://connect?backend=http%3A%2F%2Fboard%3A8080%2Fpath",
    "kria-remote://connect?backend=https%3A%2F%2Fboard%3A8080",
    "kria-remote://connect?backend=http%3A%2F%2Fboard%3A8080&app=bad%2Fid",
  ])("rejects untrusted or malformed requests: %s", (link) => {
    expect(parseDeepLink(link)).toBeNull();
  });
  it("requires the running board App identity to match the requested App", () => {
    expect(validateRequestedApp("FMC01-PAM", "FMC01-PAM")).toBe(true);
    expect(validateRequestedApp("FMC01-PAM", "FMC01-BASIC")).toBe(false);
    expect(validateRequestedApp("FMC01-PAM", null)).toBe(false);
    expect(validateRequestedApp(null, null)).toBe(true);
  });
});
