import { describe, expect, it } from "vitest";
import {
  FormatKiB,
  FormatMillicores,
  ParseCpuToMillicores,
  ParseKubernetesQuantity,
  ParseMemoryToKiB,
} from "~~/services/KubernetesQuantity";

const SUFFIXES: Array<[string, number]> = [
  ["", 1],
  ["n", 1e-9],
  ["u", 1e-6],
  ["m", 1e-3],
  ["k", 1e3],
  ["K", 1e3],
  ["M", 1e6],
  ["G", 1e9],
  ["T", 1e12],
  ["P", 1e15],
  ["E", 1e18],
  ["Ki", 1024],
  ["Mi", 1024 ** 2],
  ["Gi", 1024 ** 3],
  ["Ti", 1024 ** 4],
  ["Pi", 1024 ** 5],
  ["Ei", 1024 ** 6],
];

describe("Kubernetes quantity parser and formatter", () => {
  it.each(SUFFIXES)("parses a generic quantity with suffix %p", (suffix, factor) => {
    expect(ParseKubernetesQuantity(`2${suffix}`)).toBe(2 * factor);
  });

  it("parses CPU quantities to millicores for every suffix", () => {
    for (const [suffix, factor] of SUFFIXES) {
      expect(ParseCpuToMillicores(`2${suffix}`)).toBe(2 * factor * 1000);
    }
    expect(ParseCpuToMillicores("250m")).toBe(250);
    expect(ParseCpuToMillicores("1.5")).toBe(1500);
    expect(ParseCpuToMillicores("2")).toBe(2000);
    expect(ParseCpuToMillicores("100u")).toBeCloseTo(0.1, 10);
    expect(ParseCpuToMillicores("250n")).toBeCloseTo(0.00025, 10);
    expect(ParseCpuToMillicores(0.5)).toBe(500);
    expect(ParseCpuToMillicores("junk")).toBeNull();
    expect(ParseCpuToMillicores("1XB")).toBeNull();
    expect(ParseCpuToMillicores(undefined)).toBeNull();
  });

  it("parses memory quantities to KiB for every suffix", () => {
    for (const [suffix, factor] of SUFFIXES) {
      expect(ParseMemoryToKiB(`2${suffix}`)).toBe((2 * factor) / 1024);
    }
    expect(ParseMemoryToKiB("1Ki")).toBe(1);
    expect(ParseMemoryToKiB("128Mi")).toBe(128 * 1024);
    expect(ParseMemoryToKiB("1Gi")).toBe(1024 * 1024);
    expect(ParseMemoryToKiB("1Ti")).toBe(1024 * 1024 * 1024);
    expect(ParseMemoryToKiB("1Pi")).toBe(1024 ** 4);
    expect(ParseMemoryToKiB("1Ei")).toBe(1024 ** 5);
    expect(ParseMemoryToKiB("1k")).toBeCloseTo(1000 / 1024, 10);
    expect(ParseMemoryToKiB("100M")).toBeCloseTo((100 * 1e6) / 1024, 6);
    expect(ParseMemoryToKiB("1G")).toBeCloseTo(1e9 / 1024, 6);
    expect(ParseMemoryToKiB("1024")).toBe(1);
    expect(ParseMemoryToKiB("junk")).toBeNull();
  });

  it("formats millicores and KiB values", () => {
    expect(FormatMillicores(250)).toBe("250m");
    expect(FormatMillicores(1500)).toBe("1.50");
    expect(FormatMillicores(null)).toBe("-");
    expect(FormatMillicores(undefined)).toBe("-");
    expect(FormatMillicores(Number.NaN)).toBe("-");
    expect(FormatKiB(512)).toBe("512Ki");
    expect(FormatKiB(2048)).toBe("2.00Mi");
    expect(FormatKiB(1024 * 1024)).toBe("1.00Gi");
    expect(FormatKiB(null)).toBe("-");
    expect(FormatKiB(undefined)).toBe("-");
    expect(FormatKiB(Number.NaN)).toBe("-");
  });
});
