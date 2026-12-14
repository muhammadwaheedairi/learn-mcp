Source: https://developers.cloudflare.com/workers-ai/models/bge-m3/

Title: bge-m3

URL Source: https://developers.cloudflare.com/workers-ai/models/bge-m3/

Markdown Content:
[Skip to content](https://developers.cloudflare.com/workers-ai/models/bge-m3/#main-content)
> Documentation Index 
> Fetch the complete documentation index at: https://developers.cloudflare.com/llms.txt 
> Use this file to discover all available pages before exploring further.

[![Image 1](https://developers.cloudflare.com/_astro/logo.te5VL_aD.svg)Docs](https://developers.cloudflare.com/)[Directory](https://developers.cloudflare.com/directory/)[API](https://developers.cloudflare.com/api/)[SDKs](https://developers.cloudflare.com/fundamentals/api/reference/sdks/)[Changelog](https://developers.cloudflare.com/changelog/)

Search Ctrl K[](https://github.com/cloudflare/cloudflare-docs)[Log in Dashboard](https://dash.cloudflare.com/)

1.   [Home](https://developers.cloudflare.com/)
2.   /[Workers AI](https://developers.cloudflare.com/workers-ai/)
3.   /Models

![Image 2: BAAI logo](https://examples.aig.cloudflare.com/provider-icons/baai/brand-c0c532c71a33198d.svg)![Image 3: BAAI logo](https://examples.aig.cloudflare.com/provider-icons/baai/brand-dark-d10c2d61a2a405de.svg)

# bge-m3

Text Embeddings • BAAI

Copy as Markdown|[View as Markdown](https://developers.cloudflare.com/workers-ai/models/bge-m3/index.md)|[Agent setup](https://developers.cloudflare.com/agent-setup/)

Model ID

`@cf/baai/bge-m3`Copy

*   Cloudflare-hosted
*   Zero data retention

Multi-Functionality, Multi-Linguality, and Multi-Granularity embeddings model.

| Model Info |  |
| --- | --- |
| Context Window[↗](https://developers.cloudflare.com/workers-ai/platform/glossary/) | 60,000 tokens |
| Zero data retention | Yes |
| Unit Pricing | $0.0118 per M input tokens |

## Usage

[](https://developers.cloudflare.com/workers-ai/models/bge-m3/#usage)

```
export interface Env {
  AI: Ai;
}

export default {
  async fetch(request, env): Promise<Response> {

    // Can be a string or array of strings]
    const stories = [
      "This is a story about an orange cloud",
      "This is a story about a llama",
      "This is a story about a hugging emoji",
    ];

    const embeddings = await env.AI.run(
      "@cf/baai/bge-m3",
      {
        text: stories,
      }
    );

    return Response.json(embeddings);
  },
} satisfies ExportedHandler<Env>;
```

```
import os
import requests

ACCOUNT_ID = "your-account-id"
AUTH_TOKEN = os.environ.get("CLOUDFLARE_AUTH_TOKEN")

stories = [
  'This is a story about an orange cloud',
  'This is a story about a llama',
  'This is a story about a hugging emoji'
]

response = requests.post(
  f"https://api.cloudflare.com/client/v4/accounts/{ACCOUNT_ID}/ai/run/@cf/baai/bge-m3",
  headers={"Authorization": f"Bearer {AUTH_TOKEN}"},
  json={"text": stories}
)

print(response.json())
```

```
curl https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/ai/run/@cf/baai/bge-m3  \
  -X POST  \
  -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN"  \
  -d '{ "text": ["This is a story about an orange cloud", "This is a story about a llama", "This is a story about a hugging emoji"] }'
```

OpenAI compatible endpoints

 Workers AI also supports OpenAI compatible API endpoints for `/v1/chat/completions` and `/v1/embeddings`. For more details, refer to [Configurations](https://developers.cloudflare.com/workers-ai/configuration/open-ai-compatibility/). 

## Parameters

[](https://developers.cloudflare.com/workers-ai/models/bge-m3/#parameters)

Synchronous — Send a request and receive a complete response

query

`string`minLength:1 A query you wish to perform against the provided contexts. If no query is provided the model with respond with embeddings for contexts

▶contexts[]

`array`required List of provided contexts. Note that the index in this array is important, as the response will refer to it.

truncate_inputs

`boolean`default:false When provided with too long context should the model error out or truncate the context to fit?

request_id

`string`The async request id that can be used to obtain the results.

Batch — Send multiple requests in a single API call

▶requests[]

`array`required Batch of the embeddings requests to run using async-queue

request_id

`string`The async request id that can be used to obtain the results.

## API Schemas (Raw)

[](https://developers.cloudflare.com/workers-ai/models/bge-m3/#api-schemas)

Synchronous Input[](https://developers.cloudflare.com/workers-ai/models/bge-m3/sync-input.json "Open")[](https://developers.cloudflare.com/workers-ai/models/bge-m3/sync-input.json "Download")

Synchronous Output[](https://developers.cloudflare.com/workers-ai/models/bge-m3/sync-output.json "Open")[](https://developers.cloudflare.com/workers-ai/models/bge-m3/sync-output.json "Download")

Batch Input[](https://developers.cloudflare.com/workers-ai/models/bge-m3/batch-input.json "Open")[](https://developers.cloudflare.com/workers-ai/models/bge-m3/batch-input.json "Download")

Batch Output[](https://developers.cloudflare.com/workers-ai/models/bge-m3/batch-output.json "Open")[](https://developers.cloudflare.com/workers-ai/models/bge-m3/batch-output.json "Download")

Was this helpful?

Yes No

[Report issue](https://github.com/cloudflare/cloudflare-docs/issues/new/choose)

## On this page

*   [Overview](https://developers.cloudflare.com/workers-ai/models/bge-m3/#_top)
*   [Usage](https://developers.cloudflare.com/workers-ai/models/bge-m3/#usage)
*   [Parameters](https://developers.cloudflare.com/workers-ai/models/bge-m3/#parameters)
*   [API Schemas (Raw)](https://developers.cloudflare.com/workers-ai/models/bge-m3/#api-schemas)

[Report issue](https://github.com/cloudflare/cloudflare-docs/issues/new/choose)

[](https://developers.cloudflare.com/)[Workers AI](https://developers.cloudflare.com/workers-ai/)

/

*   [Overview](https://developers.cloudflare.com/workers-ai/)
*   
Getting started

    *   [Overview](https://developers.cloudflare.com/workers-ai/get-started/)
    *   [Workers Bindings](https://developers.cloudflare.com/workers-ai/get-started/workers-wrangler/)
    *   [REST API](https://developers.cloudflare.com/workers-ai/get-started/rest-api/)
    *   [Dashboard](https://developers.cloudflare.com/workers-ai/get-started/dashboard/)

*   
Concepts

    *   [Extraction models](https://developers.cloudflare.com/workers-ai/concepts/extraction-models/)
    *   [Decision models](https://developers.cloudflare.com/workers-ai/concepts/decision-models/)

*   [Models](https://developers.cloudflare.com/workers-ai/models/)
*   
Configuration

    *   [Workers Bindings](https://developers.cloudflare.com/workers-ai/configuration/bindings/)
    *   [OpenAI compatible API endpoints](https://developers.cloudflare.com/workers-ai/configuration/open-ai-compatibility/)
    *   [Pi AI](https://developers.cloudflare.com/workers-ai/configuration/pi-ai/)
    *   [Vercel AI SDK](https://developers.cloudflare.com/workers-ai/configuration/ai-sdk/)
    *   [Hugging Face Chat UI](https://developers.cloudflare.com/workers-ai/configuration/hugging-face-chat-ui/)

*   
Features

    *   
Asynchronous Batch API Beta

        *   [Overview](https://developers.cloudflare.com/workers-ai/features/batch-api/)
        *   [Workers Binding](https://developers.cloudflare.com/workers-ai/features/batch-api/workers-binding/)
        *   [REST API](https://developers.cloudflare.com/workers-ai/features/batch-api/rest-api/)

    *   
Function calling Beta

        *   [Overview](https://developers.cloudflare.com/workers-ai/features/function-calling/)
        *   
Embedded Beta

            *   [Overview](https://developers.cloudflare.com/workers-ai/features/function-calling/embedded/)
            *   [Get Started](https://developers.cloudflare.com/workers-ai/features/function-calling/embedded/get-started/)
            *   
Examples

                *   [Use fetch() handler](https://developers.cloudflare.com/workers-ai/features/function-calling/embedded/examples/fetch/)
                *   [Tools based on OpenAPI Spec](https://developers.cloudflare.com/workers-ai/features/function-calling/embedded/examples/openapi/)
                *   [Use KV API](https://developers.cloudflare.com/workers-ai/features/function-calling/embedded/examples/kv/)

            *   [API Reference](https://developers.cloudflare.com/workers-ai/features/function-calling/embedded/api-reference/)
            *   [Troubleshooting](https://developers.cloudflare.com/workers-ai/features/function-calling/embedded/troubleshooting/)

        *   [Traditional Beta](https://developers.cloudflare.com/workers-ai/features/function-calling/traditional/)

    *   [JSON Mode](https://developers.cloudflare.com/workers-ai/features/json-mode/)
    *   
Fine-tunes

        *   [Overview](https://developers.cloudflare.com/workers-ai/features/fine-tunes/)
        *   [Using LoRA adapters Beta](https://developers.cloudflare.com/workers-ai/features/fine-tunes/loras/)
        *   [Public LoRA adapters](https://developers.cloudflare.com/workers-ai/features/fine-tunes/public-loras/)

    *   [Prompt caching](https://developers.cloudflare.com/workers-ai/features/prompt-caching/)
    *   [Prompting](https://developers.cloudflare.com/workers-ai/features/prompting/)
    *   [Reject busy requests](https://developers.cloudflare.com/workers-ai/features/reject-if-busy/)
    *   
Markdown Conversion Beta

        *   [Overview](https://developers.cloudflare.com/workers-ai/features/markdown-conversion/)
        *   
Usage

            *   [Workers Binding](https://developers.cloudflare.com/workers-ai/features/markdown-conversion/usage/binding/)
            *   [REST API](https://developers.cloudflare.com/workers-ai/features/markdown-conversion/usage/rest-api/)

        *   [Supported Formats](https://developers.cloudflare.com/workers-ai/features/markdown-conversion/supported-formats/)
        *   [How it works](https://developers.cloudflare.com/workers-ai/features/markdown-conversion/how-it-works/)
        *   [Conversion Options](https://developers.cloudflare.com/workers-ai/features/markdown-conversion/conversion-options/)

*   
Guides

    *   [Demos and architectures](https://developers.cloudflare.com/workers-ai/guides/demos-architectures/)
    *   [Tutorials](https://developers.cloudflare.com/workers-ai/guides/tutorials/)
    *   [Agents ↗︎](https://developers.cloudflare.com/agents/)

*   
Platform

    *   [Pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/)
    *   [Data usage](https://developers.cloudflare.com/workers-ai/platform/data-usage/)
    *   [Limits](https://developers.cloudflare.com/workers-ai/platform/limits/)
    *   [Glossary](https://developers.cloudflare.com/workers-ai/platform/glossary/)
    *   [AI Gateway ↗︎](https://developers.cloudflare.com/ai-gateway/)
    *   [Errors](https://developers.cloudflare.com/workers-ai/platform/errors/)
    *   [Choose a data or storage product ↗︎](https://developers.cloudflare.com/workers/platform/storage-options/)
    *   [Event subscriptions](https://developers.cloudflare.com/workers-ai/platform/event-subscriptions/)

*   [Agents ↗︎](https://developers.cloudflare.com/agents/)
*   [Playground](https://playground.ai.cloudflare.com/)
*   [Changelog](https://developers.cloudflare.com/workers-ai/changelog/)
*   [REST API reference ↗︎API](https://developers.cloudflare.com/api/resources/ai/methods/run/)
*   
Agent resources

    *   [Agent setup ↗︎](https://developers.cloudflare.com/agent-setup/)
    *   [Cloudflare Skills ↗︎](https://github.com/cloudflare/skills)
    *   [Code Mode MCP Server ↗︎](https://github.com/cloudflare/mcp)
    *   [Domain-specific MCP Servers ↗︎MCP](https://github.com/cloudflare/mcp-server-cloudflare)
    *   [Workers AI llms.txt ↗︎](https://developers.cloudflare.com/workers-ai/llms.txt)
    *   [Workers AI llms-full.txt ↗︎](https://developers.cloudflare.com/workers-ai/llms-full.txt)
    *   [Cloudflare Docs llms.txt ↗︎](https://developers.cloudflare.com/llms.txt)
    *   [Cloudflare Docs llms-full.txt ↗︎](https://developers.cloudflare.com/llms-full.txt)

Getting started

[Plans](https://www.cloudflare.com/plans/)[Contact sales](https://www.cloudflare.com/resource/contact-enterprise-sales/)[Partners](https://www.cloudflare.com/partners/)[Find a partner](https://partnerlocator.cloudflare.com/dashboard)[Startups](https://www.cloudflare.com/startups/)[Under attack?](https://www.cloudflare.com/under-attack-hotline/)[Domain name search](https://domains.cloudflare.com/)

Company

[About](https://www.cloudflare.com/about/)[Careers](https://www.cloudflare.com/careers/)[Investors](https://cloudflare.net/)[Press](https://www.cloudflare.com/press/)[Press kit](https://www.cloudflare.com/press/press-kit/)[Global network](https://www.cloudflare.com/network/)

Public interest

[Project Galileo](https://www.cloudflare.com/galileo/)[Athenian Project](https://www.cloudflare.com/athenian/)[Cloudflare for Campaigns](https://www.cloudflare.com/campaigns/)[Project Fairshot](https://www.cloudflare.com/fair-shot/)[Impact/ESG](https://www.cloudflare.com/impact/)

Compliance

[Compliance resources](https://www.cloudflare.com/trust-hub/compliance-resources/)[Trust Hub](https://www.cloudflare.com/trust-hub/)[Data Protection](https://www.cloudflare.com/trust-hub/gdpr/)[Responsible AI](https://www.cloudflare.com/trust-hub/responsible-ai/)[Transparency report](https://www.cloudflare.com/transparency/)[Report abuse](https://www.cloudflare.com/trust-hub/abuse-approach/)

Resources

[App innovation report](https://www.cloudflare.com/resource/app-innovation-report/)[Cloudflare Radar](https://radar.cloudflare.com/)[Case studies](https://www.cloudflare.com/case-studies/)[Status](https://www.cloudflarestatus.com/)[Support](https://support.cloudflare.com/)[Events](https://www.cloudflare.com/events/)[Blog](https://blog.cloudflare.com/)

Developers

[Documentation](https://developers.cloudflare.com/)[Learning center](https://www.cloudflare.com/learning/)[Community](https://community.cloudflare.com/)

Solutions

[SSE and SASE platform](https://www.cloudflare.com/sase/)[Cloudflare AI Cloud](https://www.cloudflare.com/solutions/ai/)[AI Security](https://www.cloudflare.com/solutions/ai-security/)[Frontend Development Platform](https://www.cloudflare.com/solutions/frontends/)[Multi-Tenant Platform Development](https://www.cloudflare.com/solutions/platforms/)[Web Security Platform](https://www.cloudflare.com/solutions/security/)

[Start Building](https://dash.cloudflare.com/sign-up)[Log In](https://dash.cloudflare.com/login)

© 2026 Cloudflare, Inc.

[Privacy policy](https://www.cloudflare.com/policies/privacy/)|[Report security issues](https://www.cloudflare.com/disclosure/)|[Terms of use](https://www.cloudflare.com/policies/terms/)|[Trademark](https://www.cloudflare.com/trademark/)

|

![Image 4: privacy options](https://developers.cloudflare.com/cdn-cgi/image/onerror=redirect,width=26,height=12,format=svg/_astro/privacyoptions.BWXSiJOZ.svg)Your privacy choices

[![Image 5](https://developers.cloudflare.com/_astro/logo.te5VL_aD.svg)Docs](https://developers.cloudflare.com/)
