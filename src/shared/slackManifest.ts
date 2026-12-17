/** Slack accepts a JSON manifest when creating an app. No secret values
 * or host URLs belong in the manifest. */
export function slackManifest(botName: string): string {
  const name = botName.trim().replace(/^@/, '').slice(0, 35) || 'PopBot';
  return JSON.stringify({
    display_information: { name },
    features: {
      bot_user: { display_name: name, always_online: false },
      app_home: { messages_tab_enabled: true, messages_tab_read_only_enabled: false },
    },
    oauth_config: { scopes: { bot: ['app_mentions:read', 'channels:history', 'groups:history', 'im:history', 'files:read', 'chat:write'] } },
    settings: {
      socket_mode_enabled: true,
      event_subscriptions: { bot_events: ['app_mention', 'message.channels', 'message.groups', 'message.im'] },
    },
  }, null, 2);
}
