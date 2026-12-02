import { describe, it, expect } from "vitest";
import { createPaymentPayload, createSolanaPaymentPayload, paymentAmountUnits } from "../../src/x402";
import { TEST_PRIVATE_KEY, TEST_ACCOUNT, TEST_RECIPIENT } from "../helpers/testHelpers";

// A 402's amount is a decimal string of USDC micro-units. BigInt() reads far
// more than that: an ARRAY ["5000000"] becomes 5000000n. A caller whose own
// price check could not parse such an amount skipped the check, and the signer
// then signed it anyway — $5.00 against a $0.05 estimate.
const UNREADABLE: unknown[] = [
  ["5000000"],
  "0x4c4b40",
  " 5000000",
  "5000000 ",
  "5e6",
  "+5000000",
  "-1",
  "",
  "1.5",
  true,
  5000000,
  null,
  undefined,
  { valueOf: () => "5000000" },
];

describe("payment amount must be a plain decimal string", () => {
  it("refuses a bigint with a PaymentError, not a TypeError from its own message", () => {
    expect(() => paymentAmountUnits(5000000n)).toThrow(/payment amount 5000000n is not a whole number/);
  });

  it("reads digit strings", () => {
    expect(paymentAmountUnits("5000000")).toBe(5000000n);
    expect(paymentAmountUnits("0")).toBe(0n);
  });

  for (const amount of UNREADABLE) {
    it(`EVM signer refuses ${JSON.stringify(amount) ?? String(amount)} unsigned`, async () => {
      await expect(
        createPaymentPayload(TEST_PRIVATE_KEY, TEST_ACCOUNT.address, TEST_RECIPIENT, amount as string, "eip155:8453"),
      ).rejects.toThrow(/not a whole number of USDC micro-units/);
    });

    it(`EVM signer refuses ${JSON.stringify(amount) ?? String(amount)} even under a maxAmount`, async () => {
      await expect(
        createPaymentPayload(TEST_PRIVATE_KEY, TEST_ACCOUNT.address, TEST_RECIPIENT, amount as string, "eip155:8453", {
          maxAmount: 10_000_000n,
        }),
      ).rejects.toThrow(/not a whole number of USDC micro-units/);
    });

    it(`Solana signer refuses ${JSON.stringify(amount) ?? String(amount)} before loading anything`, async () => {
      await expect(
        createSolanaPaymentPayload(new Uint8Array(64), "11111111111111111111111111111111", "11111111111111111111111111111111", amount as string, "11111111111111111111111111111111"),
      ).rejects.toThrow(/not a whole number of USDC micro-units/);
    });
  }
});
