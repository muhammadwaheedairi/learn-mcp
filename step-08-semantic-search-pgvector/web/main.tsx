// The pages a person sees while connecting Stockroom to Claude or ChatGPT.
// Three pages, so a plain switch on the path instead of a router library.
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { BarChart3, Check, Copy, Search, ShieldCheck, Store } from "lucide-react";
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

const TAGLINE = "Your team's orders, sales and policies, inside Claude and ChatGPT.";

const features = [
  { icon: BarChart3, title: "Orders and summaries in your chat", text: "Page through orders, record new ones, and get sales totals by month, product or customer." },
  { icon: Search, title: "Policy answers with sources", text: "Ask about discounts or returns in your own words. Every answer cites its document and line, or says the policies don't cover it." },
  { icon: ShieldCheck, title: "Every company kept apart", text: "Each company's orders, documents and searches stay private to its own people." },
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

// Desktop: the dark left panel. It is as tall as the window and scrolls
// inside itself when the window is short, so the gaps never collapse.
function Intro() {
  return (
    <section className="relative hidden overflow-hidden bg-primary text-primary-foreground lg:sticky lg:top-0 lg:block lg:h-svh lg:self-start">
      <div className="pointer-events-none absolute -top-32 -right-32 size-96 rounded-full bg-primary-foreground/10 blur-3xl" />
      <div className="pointer-events-none absolute -bottom-40 -left-24 size-96 rounded-full bg-primary-foreground/5 blur-3xl" />
      <div className="relative h-full overflow-y-auto">
        <div className="flex min-h-full flex-col justify-between gap-8 p-10 xl:p-12">
          <Brand />
          <div className="max-w-md space-y-6 xl:space-y-8">
            <div className="space-y-3">
              <h1 className="text-3xl font-semibold leading-tight tracking-tight xl:text-4xl">{TAGLINE}</h1>
              <p className="text-primary-foreground/70">Sign in once, then ask about your orders, sales and policies from any chat.</p>
            </div>
            <ul className="space-y-4 xl:space-y-5">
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
          <div className="max-w-md"><ConnectorUrl dark /></div>
        </div>
      </div>
    </section>
  );
}

// Mobile and tablet: a dark header the form card rises over.
function MobileHeader() {
  return (
    <header className="bg-primary px-4 pt-10 pb-20 text-primary-foreground sm:pt-14 lg:hidden">
      <div className="mx-auto w-full max-w-md">
        <Brand />
        <h1 className="mt-6 text-2xl font-semibold leading-tight tracking-tight sm:text-3xl">{TAGLINE}</h1>
      </div>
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
      <section className="-mt-12 flex flex-1 justify-center px-4 pb-12 lg:mt-0 lg:items-center lg:px-10 lg:py-10">
        <div className="w-full max-w-md space-y-10">
          <div className="[&>*]:shadow-lg lg:[&>*]:shadow-sm">
            <Page />
          </div>
          <MobileExtras />
        </div>
      </section>
    </main>
  </StrictMode>,
);