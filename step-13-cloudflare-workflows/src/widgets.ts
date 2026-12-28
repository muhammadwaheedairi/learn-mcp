// MCP Apps resource mime type for widgets
export const RESOURCE_MIME_TYPE = "text/html;profile=mcp-app";

// Import widget HTML files at build time (no filesystem access at runtime)
import ordersTableHtml from "../.widgets-dist/orders-table/index.html?raw";
import salesChartHtml from "../.widgets-dist/sales-chart/index.html?raw";
import orderFormHtml from "../.widgets-dist/order-form/index.html?raw";

// Map widget URIs to their HTML content
export const widgetMap: Record<string, string> = {
  "ui://widgets/orders-table": ordersTableHtml,
  "ui://widgets/sales-chart": salesChartHtml,
  "ui://widgets/order-form": orderFormHtml,
};
