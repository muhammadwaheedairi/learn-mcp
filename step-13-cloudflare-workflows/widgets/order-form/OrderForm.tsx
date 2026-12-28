import "../styles.css";
import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@modelcontextprotocol/ext-apps";

interface Customer {
  id: string;
  name: string;
  email: string;
}

interface Product {
  id: string;
  name: string;
  price: number;
  sku: string;
}

interface OrderLine {
  sku: string;
  quantity: number;
}

const FALLBACK_CURRENCY = "USD";

function makeMoney(currency: string) {
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency });
  } catch {
    return new Intl.NumberFormat(undefined, { style: "currency", currency: FALLBACK_CURRENCY });
  }
}

const fieldClass =
  "w-full rounded-sm border border-border bg-canvas px-3 py-2 text-ink " +
  "disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";
const labelClass = "mb-1 block text-xs font-medium text-muted";

function OrderFormWidget() {
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [selectedCustomerEmail, setSelectedCustomerEmail] = useState("");
  const [lines, setLines] = useState<OrderLine[]>([{ sku: "", quantity: 1 }]);
  const [status, setStatus] = useState<"idle" | "submitting" | "success" | "error">("idle");
  const [message, setMessage] = useState("");
  const [currency, setCurrency] = useState(FALLBACK_CURRENCY);
  const [app, setApp] = useState<App | null>(null);

  const money = makeMoney(currency);

  const applyTheme = (theme?: string) => {
    if (theme) document.documentElement.className = theme;
  };

  const applyToolResult = (result: {
    structuredContent?: unknown;
    content?: Array<{ type: string; text?: string }>;
    isError?: boolean;
  }) => {

    if (result.structuredContent) {
      const data = result.structuredContent as {
        customers?: Customer[];
        products?: Product[];
        order_number?: string;
        line_count?: number;
        total?: string;
      };

      if (data.customers) setCustomers(data.customers);
      if (data.products) setProducts(data.products);

      if (data.order_number) {
        setStatus("success");
        setMessage(
          `Order ${data.order_number} created successfully! ` +
            `Total: ${money.format(parseFloat(data.total || "0"))} ` +
            `(${data.line_count} line${data.line_count !== 1 ? "s" : ""})`
        );
        setTimeout(() => {
          setSelectedCustomerEmail("");
          setLines([{ sku: "", quantity: 1 }]);
          setStatus("idle");
          setMessage("");
        }, 4000);
      }
    }

    if (result.isError) {
      setStatus("error");
      const content = result.content?.[0];
      const errorText = content?.type === "text" && content.text ? content.text : "Failed to create order";
      setMessage(errorText);
    }
  };

  useEffect(() => {
    const appInstance = new App(
      { name: "OrderForm", version: "1.0.0" },
      {},
      { autoResize: true }
    );

    appInstance.ontoolresult = (result) => {
      applyToolResult(result);
    };

    appInstance.onhostcontextchanged = (context) => applyTheme(context.theme);

    appInstance.connect().then(async () => {
      applyTheme(appInstance.getHostContext()?.theme);
      // Currency comes from the existing get_company_settings tool (no server change).
      try {
        const settings = await appInstance.callServerTool({ name: "get_company_settings", arguments: {} });
        const code = (settings.structuredContent as { currency?: string } | undefined)?.currency;
        if (code) setCurrency(code);
      } catch {
        /* keep the fallback currency */
      }
    });

    setApp(appInstance);
  }, []);

  const addLine = () => {
    setLines([...lines, { sku: "", quantity: 1 }]);
  };

  const removeLine = (index: number) => {
    if (lines.length > 1) {
      setLines(lines.filter((_, i) => i !== index));
    }
  };

  const updateLine = (index: number, field: keyof OrderLine, value: string | number) => {
    const updated = [...lines];
    updated[index] = { ...updated[index], [field]: value };
    setLines(updated);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!app || !selectedCustomerEmail || lines.some((line) => !line.sku || line.quantity < 1)) {
      setStatus("error");
      setMessage("Please fill in all fields");
      return;
    }

    setStatus("submitting");
    setMessage("");

    try {
      const result = await app.callServerTool({
        name: "create_order",
        arguments: {
          customer_email: selectedCustomerEmail,
          lines: lines.map((line) => ({
            sku: line.sku,
            quantity: line.quantity,
          })),
        },
      });
      applyToolResult(result);
    } catch (error) {
      setStatus("error");
      setMessage(error instanceof Error ? error.message : "Failed to create order");
    }
  };

  const getTotal = () => {
    return lines.reduce((sum, line) => {
      const product = products.find((p) => p.sku === line.sku);
      return sum + (product?.price || 0) * line.quantity;
    }, 0);
  };

  return (
    <div className="max-w-2xl bg-canvas p-4 font-sans text-sm text-ink">
      <h3 className="mb-4 text-lg font-semibold">Create New Order</h3>

      {status === "success" && (
        <div role="status" className="mb-4 rounded-md border border-primary p-3">
          {message}
        </div>
      )}

      {status === "error" && (
        <div role="alert" className="mb-4 rounded-md border border-error p-3 text-error">
          {message}
        </div>
      )}

      {customers.length === 0 || products.length === 0 ? (
        <div className="text-muted">Loading customers and products...</div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className={labelClass} htmlFor="customer">
              Customer
            </label>
            <select
              id="customer"
              value={selectedCustomerEmail}
              onChange={(e) => setSelectedCustomerEmail(e.target.value)}
              className={fieldClass}
              disabled={status === "submitting"}
              required
            >
              <option value="">Select a customer</option>
              {customers.map((customer) => (
                <option key={customer.id} value={customer.email}>
                  {customer.name} ({customer.email})
                </option>
              ))}
            </select>
          </div>

          <div>
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-medium text-muted">Products</span>
              <button
                type="button"
                onClick={addLine}
                className="rounded-sm text-sm font-medium text-primary hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:opacity-40"
                disabled={status === "submitting"}
              >
                + Add line
              </button>
            </div>

            {lines.map((line, index) => (
              <div key={index} className="mb-2 flex gap-2">
                <select
                  aria-label={`Product for line ${index + 1}`}
                  value={line.sku}
                  onChange={(e) => updateLine(index, "sku", e.target.value)}
                  className={`${fieldClass} flex-1`}
                  disabled={status === "submitting"}
                  required
                >
                  <option value="">Select a product</option>
                  {products.map((product) => (
                    <option key={product.id} value={product.sku}>
                      {product.name} - {money.format(product.price)} ({product.sku})
                    </option>
                  ))}
                </select>

                <input
                  aria-label={`Quantity for line ${index + 1}`}
                  type="number"
                  min="1"
                  value={line.quantity}
                  onChange={(e) => updateLine(index, "quantity", parseInt(e.target.value) || 1)}
                  className={`${fieldClass} w-20`}
                  disabled={status === "submitting"}
                  required
                />

                {lines.length > 1 && (
                  <button
                    type="button"
                    onClick={() => removeLine(index)}
                    aria-label={`Remove line ${index + 1}`}
                    className="rounded-sm px-3 py-2 text-error hover:bg-surface focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:opacity-40"
                    disabled={status === "submitting"}
                  >
                    ×
                  </button>
                )}
              </div>
            ))}
          </div>

          <div className="border-t border-border pt-4">
            <div className="mb-4 flex items-center justify-between">
              <span className="text-lg font-semibold">Estimated Total:</span>
              <span className="text-lg font-bold tabular-nums">{money.format(getTotal())}</span>
            </div>

            <button
              type="submit"
              disabled={status === "submitting" || !selectedCustomerEmail || lines.some((l) => !l.sku)}
              className="w-full rounded-sm bg-primary px-4 py-3 font-medium text-canvas hover:bg-primary-hover active:bg-primary-pressed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            >
              {status === "submitting" ? "Creating Order..." : "Create Order"}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(<OrderFormWidget />);
}