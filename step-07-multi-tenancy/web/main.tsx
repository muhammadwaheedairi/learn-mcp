// The pages a person sees while connecting Stockroom to Claude or ChatGPT.
// Three pages, so a plain switch on the path instead of a router library.
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { BarChart3, Check, Copy, ShieldCheck, Store, Users } from "lucide-react";
import "./index.css";
import { SignIn } from "./pages/SignIn";
import { SelectCompany } from "./pages/SelectCompany";
import { Consent } from "./pages/Consent";
import { AcceptInvitation } from "./pages/AcceptInvitation";
import { Button } from "@/components/ui/button";

function Page() {
  switch (window.location.pathname) {
    case "/select-company":
      return <SelectCompany />;
    case "/consent":
      return <Consent />;
    case "/accept-invitation":
      return <AcceptInvitation />;
    default:
      return <SignIn />;
  }
}

const TAGLINE = "Your team's orders and sales, inside Claude and ChatGPT.";

const features = [
  { icon: BarChart3, title: "Orders and summaries in your chat", text: "Page through orders, filter them, record new ones, and get sales totals by month, product or customer." },
  { icon: Users, title: "Teams, roles and settings", text: "Admins set company settings and invite or remove people. Members keep to their own work." },
  { icon: ShieldCheck, title: "Every company kept apart", text: "One server serves many companies. Each one's data stays private, and a large company can have its own database." },
];

function Brand() {
  return (
    <div className="flex items-center gap-2 text-lg font-semibold">
      <div className="flex size-9 items-center justify-center rounded-lg bg-primary-foreground text-primary">
        <Store className="size-5" />
      </div>
      Stockroom
    </div>
  );
}

function ConnectorUrl({ dark = false }: { dark?: boolean }) {
  const url = `${window.location.origin}/mcp`;
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard blocked: the URL is still on screen to copy by hand.
    }
  }
  const box = dark
    ? "border-primary-foreground/20 bg-primary-foreground/10"
    : "bg-muted/50";
  const btn = dark
    ? "text-primary-foreground hover:bg-primary-foreground/15 hover:text-primary-foreground"
    : "";
  return (
    <div className="space-y-2">
      <p className={`text-xs font-medium uppercase tracking-wide ${dark ? "text-primary-foreground/60" : "text-muted-foreground"}`}>
        Connector URL
      </p>
      <div className={`flex items-center gap-2 rounded-lg border p-1 pl-3 ${box}`}>
        <code className="min-w-0 flex-1 truncate text-xs sm:text-sm">{url}</code>
        <Button type="button" size="sm" variant="ghost" className={btn} onClick={copy} aria-label="Copy connector URL">
          {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
        </Button>
      </div>
    </div>
  );
}

// Desktop: the dark left panel.
function Intro() {
  return (
    <section className="relative hidden flex-col justify-between overflow-hidden bg-primary p-12 text-primary-foreground lg:flex">
      <div className="pointer-events-none absolute -top-32 -right-32 size-96 rounded-full bg-primary-foreground/10 blur-3xl" />
      <div className="pointer-events-none absolute -bottom-40 -left-24 size-96 rounded-full bg-primary-foreground/5 blur-3xl" />
      <div className="relative"><Brand /></div>
      <div className="relative max-w-md space-y-10">
        <div className="space-y-4">
          <h1 className="text-4xl font-semibold leading-tight tracking-tight">{TAGLINE}</h1>
          <p className="text-primary-foreground/70">Sign in once, then manage your orders and sales from any chat.</p>
        </div>
        <ul className="space-y-6">
          {features.map(({ icon: Icon, title, text }) => (
            <li key={title} className="flex gap-4">
              <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary-foreground/10">
                <Icon className="size-4" />
              </div>
              <div>
                <p className="font-medium">{title}</p>
                <p className="text-sm text-primary-foreground/70">{text}</p>
              </div>
            </li>
          ))}
        </ul>
      </div>
      <div className="relative max-w-md"><ConnectorUrl dark /></div>
    </section>
  );
}

// Mobile: a dark header the form card rises over.
function MobileHeader() {
  return (
    <header className="bg-primary px-6 pt-10 pb-20 text-primary-foreground lg:hidden">
      <Brand />
      <h1 className="mt-6 text-2xl font-semibold leading-tight tracking-tight">{TAGLINE}</h1>
    </header>
  );
}

function MobileExtras() {
  return (
    <div className="space-y-8 lg:hidden">
      <ul className="space-y-4">
        {features.map(({ icon: Icon, title, text }) => (
          <li key={title} className="flex gap-3">
            <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <div>
              <p className="text-sm font-medium">{title}</p>
              <p className="text-sm text-muted-foreground">{text}</p>
            </div>
          </li>
        ))}
      </ul>
      <ConnectorUrl />
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <main className="flex min-h-svh flex-col bg-background lg:grid lg:grid-cols-2">
      <Intro />
      <MobileHeader />
      <section className="-mt-12 flex flex-1 justify-center px-4 pb-12 lg:mt-0 lg:items-center lg:p-10">
        <div className="w-full max-w-sm space-y-10">
          <div className="[&>*]:shadow-lg lg:[&>*]:shadow-sm">
            <Page />
          </div>
          <MobileExtras />
        </div>
      </section>
    </main>
  </StrictMode>,
);