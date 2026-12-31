import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const m = vi.hoisted(() => ({
  subtotal: 10000,
  createOrder: vi.fn(),
  initialize: vi.fn(),
  items: [{ productId: 1, name: "Ankara", slug: "ankara", category: "Fabric", image: "", selectedLength: "5 yards", quantity: 1, unitPrice: 10000, lineTotal: 10000 }],
}));

vi.mock("next-auth", () => ({ getServerSession: vi.fn(async () => null) }));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/db", () => ({ hasDatabase: () => true }));
vi.mock("@/lib/db/users", () => ({ getUserByEmail: vi.fn(async () => null) }));
vi.mock("@/lib/db/orders", () => ({ createOrder: m.createOrder }));
vi.mock("@/lib/env", () => ({ validateEnvOnce: () => {} }));
vi.mock("@/lib/rate-limit", () => ({
  clientIp: () => "test",
  rateLimit: () => ({ ok: true }),
  rateLimitHeaders: () => ({}),
}));
vi.mock("@/lib/paystack", () => ({
  isPaystackConfigured: () => true,
  initializePaystackPayment: m.initialize,
}));
vi.mock("@/lib/order-pricing", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/order-pricing")>()),
  priceCartFromCatalog: async () => ({ ok: true, items: m.items, subtotal: m.subtotal }),
}));

import { POST } from "@/app/api/paystack/initialize/route";
import { getShippingFee } from "@/lib/shipping";

function request(amount: number) {
  return new NextRequest("http://localhost/api/paystack/initialize", {
    method: "POST",
    body: JSON.stringify({
      email: "buyer@example.com",
      amount,
      metadata: {
        cartItems: m.items,
        shipping: { fullName: "Buyer", phone: "08000000000", address: "1 Market Road", city: "Kano", state: "Kano" },
      },
    }),
  });
}

describe("initialize checkout payment", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.SHIPPING_FEE_NGN;
    m.createOrder.mockImplementation(async (input) => ({ id: 42, ...input }));
    m.initialize.mockImplementation(async ({ reference }) => ({
      status: true,
      message: "Authorization URL created",
      data: { authorization_url: "https://checkout.example.com/pay", access_code: "test", reference },
    }));
  });

  it.each([10000, 75000])("creates a linked pending payment for subtotal %i", async (subtotal) => {
    m.subtotal = subtotal;
    const shippingFee = subtotal >= 75000 ? 0 : getShippingFee();
    const res = await POST(request(subtotal + shippingFee));
    const data = await res.json();
    expect(res.status).toBe(200);
    const order = m.createOrder.mock.calls[0][0];
    expect(order).toMatchObject({ email: "buyer@example.com", fullName: "Buyer", phone: "08000000000", shippingFee, paymentMethod: "paystack", status: "pending" });
    expect(order.orderNumber).toMatch(/^BIYORA-/);
    expect(m.initialize).toHaveBeenCalledWith(expect.objectContaining({
      reference: order.orderNumber,
      amount: (subtotal + shippingFee) * 100,
      metadata: expect.objectContaining({ orderNumber: order.orderNumber }),
    }));
    expect(data).toMatchObject({ success: true, authorizationUrl: "https://checkout.example.com/pay", authorization_url: "https://checkout.example.com/pay", reference: order.orderNumber, orderId: 42 });
  });

  it("rejects a mismatched total before creating an order", async () => {
    m.subtotal = 10000;
    const res = await POST(request(100));
    expect(res.status).toBe(400);
    expect(m.createOrder).not.toHaveBeenCalled();
    expect(m.initialize).not.toHaveBeenCalled();
  });
});
