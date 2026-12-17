# Remote bots

Build the desktop and the host from the same revision. Run `npm run build:host`, deploy `dist-host/popbot-host.cjs` to the machine that runs the bot and restart the service. Keep its config and workspaces directory. Add it under **Preferences → Hosts**.

## Choose accounts by machine

Manage the master Claude and Codex lists under **Preferences**. In **Bots**, use the Claude and Codex buttons for **This computer** and for each remote machine. The same controls are available in a chat. Check the accounts allowed on that machine, choose one active account per provider and save. The title bar controls this computer. A switch affects all chats and bots using that provider on the selected machine as their turns finish.

For example, assign your two personal accounts to the Mac and two automation accounts to Windows. Only the checked accounts for Windows are sent to it. Use a trusted private connection. The desktop refreshes those credentials periodically. After a restart, the host waits for the assigning desktop to reconnect before starting work with a desktop-managed account. Existing remote hosts default to their machine login until you assign accounts.

For accounts that must stay on the remote machine, use its CLI login or set these variables in the daemon's service environment and restart it. Substitute a unique uppercase name for WORK.

- `POPBOT_CLAUDE_ACCOUNT_WORK` holds a Claude setup token.
- `POPBOT_CODEX_ACCOUNT_WORK` holds JSON containing `accessToken`, `chatgptAccountId` and optionally `planType`. Renew this token on the host when it expires.

The picker groups host-only and desktop-managed credentials separately. Selecting an account from the other group replaces the checked group. Tokens stay out of the bot configuration and listings.

## Configure a bot

In **Bots → New bot**, choose a host, agent, repository or scratch folder and standing instructions. Add any combination of triggers. Every trigger can supply its own prompt.

- **New chat on trigger (loop)** creates independent numbered chats, such as Scout #1 and Scout #2. Open them under the bot's name. Each gets a separate working directory. The scheduler stays alive when a chat closes or the desktop disconnects.
- Unchecked, all triggers use the same ongoing chat. This shares context across triggers. Use separate chats for different audiences.
- Slack threads stay open until the idle timeout, even after a completion marker. For other triggers, a final line of `*****TASK COMPLETE*****` closes a numbered chat when no follow-up is pending. New bots default to four hours of inactivity. Existing bots keep their saved timeout. Set **Close after** to change it. The host checks each minute. Busy chats are exempt.
- Scheduled triggers use five-field cron in the host's local time. GitHub checks open PRs matching any configured label using the existing GitHub identity and change detector.
- Use **Other secrets** for additional environment variables. Enter one `KEY=value` per line and click **Save secrets** when editing an existing bot. Everything after the first `=` is literal, including spaces and quotes. Enter the same name to replace a value or use **Clear** beside a saved name to remove it. The desktop shows only saved names. Values are stored in the host config and available to commands in new agent processes for this bot. Built-in credential names and host runtime settings are reserved.
- Notion access is optional. Enter a personal access token under **Notion** in the bot panel. The host stores it in the bot config and passes it to new agent processes as `NOTION_TOKEN`. Commands the bot runs can read the token. Use **Clear** to remove it from the config.
- Under **Discord**, enter a bot token for `DISCORD_BOT_TOKEN` or an OAuth2 access token for `DISCORD_ACCESS_TOKEN`. The host stores each token separately and makes it available to commands in new agent processes. Replace expired OAuth2 tokens manually. Use **Clear** to remove either token. Never enter a personal browser session token.
- Linear checks open issues by team key and label. A key saved under **Linear** is available to commands in new agent processes as `LINEAR_API_KEY`, even without a Linear trigger. For host-only polling and comments, leave the bot key blank and set `POPBOT_LOOP_DEFAULT_LINEAR_KEY` on the host. The first poll picks up every matching issue. Changes to title, description and workflow state trigger updates. Enable comments to post the final answer on completion. See [Linear API access](https://linear.app/developers/graphql).

Agents can run tools without a person approving each action. Use a dedicated low-privilege host, limit who can label issues or PRs, and restrict Slack access. Review the first matching ticket set before enabling unattended work.

## Activate Slackbot

1. Add **Slack mentions & DMs**. The trigger uses the PopBot name automatically. Choose **Copy Slack manifest** and **Open Slack apps**. In [Slack app settings](https://api.slack.com/apps), create an app from a manifest, choose the workspace and paste the JSON. Install the app and obtain any required workspace approval. The name in Slack comes from the installed app.
2. Under Basic Information, generate an app-level token with `connections:write`. Enter this token in **Slack → App token** and the installed bot token from OAuth & Permissions in **Bot token**. The DEFAULT profile uses these fields. Like the GitHub token, they are stored in the host config file. Keep the host and connection private. The desktop shows only whether a value is saved.

   Alternatively, leave both fields empty and set the following service environment variables on the host, then restart the service.
   - `POPBOT_LOOP_DEFAULT_SLACK_APP_TOKEN` holds the app-level token beginning with `xapp-`.
   - `POPBOT_LOOP_DEFAULT_SLACK_BOT_TOKEN` holds the installed bot token beginning with `xoxb-` from OAuth & Permissions.
3. By default, anyone who can DM the app or mention it in a joined channel can start agent tasks. A channel filter also applies to DM conversation IDs. Under **Restrict access (optional)**, enter comma-separated channel IDs or user IDs to limit access. Clear either field to remove that restriction. Set the activation prompt and choose whether answers are posted. Click **Activate Slackbot** and check for **Connected** in Bots.
4. Send a new one-to-one DM to start a task without an @mention. Reply in that thread to continue it. If the task has timed out or the host missed the original DM, a threaded DM starts a new task in the same thread. Each new top-level DM starts a separate task.
5. Invite the app to the channel. Mention it in a message or in a thread. Follow-up replies from trusted users in that active thread go to the same task. A reply steers the active turn immediately when the provider supports it. Other threads sharing the same chat wait their turn. No repeat mention is needed. After the idle timeout, a new reply starts a fresh task in the same thread. The host remembers the 1,000 most recently active threads per bot for seven days from the last accepted message, including across restarts. Mention the app again in older threads. The bot receives new events and does not backfill earlier thread history.

Each prompt includes the sender’s Slack user ID, the original requester’s ID when known, the workspace ID when available, the channel ID, and the thread and message timestamps.

Message text is truncated after 8,000 characters. The host delivers up to four Slack-hosted images per message (PNG, JPEG, GIF or WebP, up to 4 MiB each) as agent attachments, including messages with no text. A skipped file adds a notice to the prompt. The host uses the bot token to download [private Slack files](https://docs.slack.dev/reference/objects/file-object/).

For existing Slack apps, add the **im:history** and **files:read** bot scopes under **OAuth & Permissions**, subscribe to **message.im** under **Event Subscriptions → Subscribe to bot events**, enable sending messages in **App Home → Messages Tab**, and reinstall the app to grant the scopes. See [Slack's DM event documentation](https://docs.slack.dev/reference/events/message.im/).

The manifest uses [Socket Mode](https://docs.slack.dev/apis/events-api/using-socket-mode/) with an outbound connection. No public webhook is required. It subscribes to direct messages, mentions and public/private channel messages to receive thread replies. PopBot discards unrelated messages and ignores bots. For public channels only, remove `groups:history` and `message.groups` before installing. See [Slack app manifests](https://docs.slack.dev/app-manifests/configuring-apps-with-app-manifests/) and [thread replies](https://docs.slack.dev/reference/methods/chat.postMessage/).

Use one listening host per Slack app. For another app, give it its own profile and replace DEFAULT in both variable names. Slack distributes events between simultaneous connections to the same app.
