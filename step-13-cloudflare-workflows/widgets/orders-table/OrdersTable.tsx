import "../styles.css";
import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@modelcontextprotocol/ext-apps";

interface Order {
  order_number: string;
  order_date: string;
  customer_name: string;
  customer_email: string;
  line_count: number;
  total: string;
}

const FALLBACK_CURRENCY = "USD";

function makeMoney(currency: string) {
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency });
  } catch {
    return new Intl.NumberFormat(undefined, { style: "currency", currency: FALLBACK_CURRENCY });
  }
}

const headCell = "px-4 py-3 text-xs font-medium text-muted";

function OrdersTableWidget() {
  const [orders, setOrders] = useState<Order[]>([]);
  const [currency, setCurrency] = useState(FALLBACK_CURRENCY);
  const appRef = useRef<App | null>(null);

  const applyTheme = (theme?: string) => {
    if (theme) document.documentElement.className = theme;
  };

  useEffect(() => {
    const app = new App(
      { name: "OrdersTable", version: "1.0.0" },
      {},
      { autoResize: true }
    );
    appRef.current = app;

    app.ontoolresult = (result) => {
      if (result.structuredContent) {
        const data = result.structuredContent as { orders?: Order[] };
        setOrders(data.orders || []);
      }
    };

    app.onhostcontextchanged = (context) => applyTheme(context.theme);

    app.connect().then(async () => {
      applyTheme(app.getHostContext()?.theme);
      // Currency comes from the existing get_company_settings tool (no server change).
      try {
        const settings = await app.callServerTool({ name: "get_company_settings", arguments: {} });
        const code = (settings.structuredContent as { currency?: string } | undefined)?.currency;
        if (code) setCurrency(code);
      } catch {
        /* keep the fallback currency */
      }
    });
  }, []);

  const handleRowClick = (order: Order) => {
    appRef.current?.sendMessage({
      role: "user",
      content: [
        {
          type: "text",
          text: `Show details for order ${order.order_number}`,
        },
      ],
    });
  };

  const money = makeMoney(currency);

  return (
    <div className="bg-canvas p-4 font-sans text-sm text-ink">
      <div className="overflow-x-auto rounded-md border border-border">
        <table className="min-w-full border-collapse text-left">
          <thead className="bg-surface">
            <tr className="border-b border-border">
              <th className={headCell}>Order #</th>
              <th className={headCell}>Date</th>
              <th className={headCell}>Customer</th>
              <th className={`${headCell} text-right`}>Lines</th>
              <th className={`${headCell} text-right`}>Total</th>
            </tr>
          </thead>
          <tbody>
            {orders.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-4 py-4 text-center text-muted">
                  No orders to display
                </td>
              </tr>
            ) : (
              orders.map((order, idx) => (
                <tr
                  key={`${order.order_number}-${idx}`}
                  onClick={() => handleRowClick(order)}
                  className="cursor-pointer border-b border-border last:border-b-0 hover:bg-surface"
                >
                  <td className="whitespace-nowrap px-4 py-3 font-medium">{order.order_number}</td>
                  <td className="whitespace-nowrap px-4 py-3 text-muted">
                    {new Date(order.order_date).toLocaleDateString()}
                  </td>
                  <td className="px-4 py-3">
                    <div className="font-medium">{order.customer_name}</div>
                    <div className="text-xs text-muted">{order.customer_email}</div>
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-right tabular-nums">{order.line_count}</td>
                  <td className="whitespace-nowrap px-4 py-3 text-right font-medium tabular-nums">
                    {money.format(parseFloat(order.total))}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(<OrdersTableWidget />);
}