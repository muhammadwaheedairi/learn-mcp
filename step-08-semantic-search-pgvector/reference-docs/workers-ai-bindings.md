Source: https://developers.cloudflare.com/workers-ai/configuration/bindings/

Title: Workers Bindings

URL Source: https://developers.cloudflare.com/workers-ai/configuration/bindings/

Markdown Content:
1.   [Home](https://developers.cloudflare.com/)
2.   /[Workers AI](https://developers.cloudflare.com/workers-ai/)
3.   /Configuration
4.   /Workers Bindings

Last updated Dec 8, 2026[View as Markdown](https://developers.cloudflare.com/workers-ai/configuration/bindings/index.md)[Agent setup](https://developers.cloudflare.com/agent-setup/)
[Workers](https://developers.cloudflare.com/workers/) provides a serverless execution environment that allows you to create new applications or augment existing ones.

To use Workers AI with Workers, you must create a Workers AI [binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/). Bindings allow your Workers to interact with resources, like Workers AI, on the Cloudflare Developer Platform. You can create bindings in the Cloudflare dashboard or by updating your Worker configuration file ([`cloudflare.config.ts`](https://developers.cloudflare.com/cf/projects/cloudflare-config/) or your [Wrangler configuration file](https://developers.cloudflare.com/workers/wrangler/configuration/)).

To bind Workers AI to your Worker, add the `AI` binding to your Worker configuration file:

cloudflare.config.ts ts

```
import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
worker: {
	name: "my-worker",
	entrypoint,
	// Set this to today's date
	compatibilityDate: "2026-12-14",
	env: {
		AI: bindings.ai({ dev: { remote: true } }), // Available in your Worker on env.AI
	},
},
});
```

```
{
	"ai": {
		"binding": "AI" // i.e. available in your Worker on env.AI
	}
}
```

```
[ai]
binding = "AI"
```

Workers AI has no local simulation. Even during local development (`cf dev` or `wrangler dev`), inference calls execute remotely on Cloudflare's network and incur standard usage charges. In `cloudflare.config.ts`, set `dev: { remote: true }` on `bindings.ai({ dev: { remote: true } })` so `cf dev` proxies AI requests to Cloudflare's network (without it, `env.AI.run()` fails locally with a remote-binding error). In Wrangler configuration, you can set `"remote": true` explicitly. For more information, refer to [Remote bindings](https://developers.cloudflare.com/workers/local-development/#remote-bindings).

[Pages Functions](https://developers.cloudflare.com/pages/functions/) allow you to build full-stack applications with Cloudflare Pages by executing code on the Cloudflare network. Functions are Workers under the hood.

To configure a Workers AI binding in your Pages Function, you must use the Cloudflare dashboard. Refer to [Workers AI bindings](https://developers.cloudflare.com/pages/functions/bindings/#workers-ai) for instructions.

You can route binding calls through [AI Gateway](https://developers.cloudflare.com/ai-gateway/usage/providers/workersai/) to use its [spend limits](https://developers.cloudflare.com/ai-gateway/features/spend-limits/) and [rate limiting](https://developers.cloudflare.com/ai-gateway/features/rate-limiting/). These limits apply only to requests routed through the gateway.

`async env.AI.run()` runs a model. Takes a model as the first parameter, and an object as the second parameter.

```
const answer = await env.AI.run('@cf/meta/llama-3.1-8b-instruct', {
    prompt: "What is the origin of the phrase 'Hello, World'"
});
```

**Parameters**

*   `model``string`required

    *   The model to run.

**Supported options**

    *   `stream``boolean`optional
        *   Returns a stream of results as they are available.

```
const answer = await env.AI.run('@cf/meta/llama-3.1-8b-instruct', {
    prompt: "What is the origin of the phrase 'Hello, World'",
    stream: true
});

return new Response(answer, {
    headers: { "content-type": "text/event-stream" }
});
```

[Previous Models](https://developers.cloudflare.com/workers-ai/models/)[Next OpenAI compatible API endpoints](https://developers.cloudflare.com/workers-ai/configuration/open-ai-compatibility/)
