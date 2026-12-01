import type { ICredentialTestRequest, ICredentialType, INodeProperties } from "n8n-workflow";

/**
 * A Discord-compatible webhook URL served by vector-sdk-js's webhook server (`vector-webhooks`) or by a bot built
 * on it. Posting needs no bot in n8n.
 */
export class VectorWebhookApi implements ICredentialType {
  name = "vectorWebhookApi";
  displayName = "Vector Webhook";
  documentationUrl = "https://github.com/lucky-edgelord/vector-sdk-n8n#webhook-credential";
  icon = "file:vector.svg" as const;
  properties: INodeProperties[] = [
    {
      displayName: "Webhook URL",
      name: "webhookUri",
      type: "string",
      typeOptions: { password: true },
      default: "",
      required: true,
      placeholder: "https://hooks.example.com/api/webhooks/<id>/<token>",
      description: "The URL from the bot's `/webhook create` command or `vector-webhooks create`",
    },
  ];
  test: ICredentialTestRequest = { request: { baseURL: "={{$credentials.webhookUri}}", method: "GET" } };
}
