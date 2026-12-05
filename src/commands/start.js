/**
 * `/start-prism` — open the dashboard on the machine running the bot.
 *
 * This is the one-button path the owner asked for: type it in Discord, press the
 * button, and the local dashboard opens. It is deliberately separate from `/prism`
 * because the two answer different questions. `/prism` is for a server manager and
 * points at the public address. This one is for whoever runs the bot and points at
 * the address that only exists on that machine, so it is owner-only.
 *
 * It also has to work when the bot is *not* connected, which is why the dashboard
 * no longer waits for a successful login before it starts. The command replies
 * with the address and a link button; nothing here needs a gateway.
 */
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  InteractionContextType,
  MessageFlags,
  SlashCommandBuilder,
} from 'discord.js';
import { env } from '../config.js';
import { isOwner } from '../licensing.js';

const COLORS = { prism: 0x2fe06b, warn: 0xffc857 };

/**
 * The address to hand the owner.
 *
 * `/start-prism` is about *this machine*, so the primary link is the loopback
 * address. It is built from the port rather than copied from DASHBOARD_BASE_URL
 * because a deployment whose base URL is a public domain would otherwise send the
 * owner to the public site when they meant to open the local one. The socket may be
 * bound to 0.0.0.0, which is not a browser address, so that becomes 127.0.0.1.
 */
function localAddress() {
  const host = !env.dashboardHost || env.dashboardHost === '0.0.0.0' || env.dashboardHost === '::'
    ? '127.0.0.1'
    : env.dashboardHost;
  return `http://${host}:${env.dashboardPort}/dashboard.html`;
}

/** The configured address, only when it is not the same as the local one. */
function publishedAddress() {
  const configured = `${env.dashboardBaseUrl}/dashboard.html`;
  return configured === localAddress() ? null : configured;
}

const startPrism = {
  data: new SlashCommandBuilder()
    .setName('start-prism')
    .setDescription('Owner only: open the local PRISM dashboard')
    .setContexts(InteractionContextType.Guild, InteractionContextType.BotDM),

  async execute(interaction) {
    if (!isOwner(interaction.user.id, env.ownerId)) {
      await interaction.reply({
        content: 'Only the bot owner can use `/start-prism`. Server managers should use `/prism`.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const url = localAddress();
    const published = publishedAddress();
    // The dashboard is started before login, so it is up even when Discord is not
    // connected or the token is wrong. Saying which state it is in removes the
    // guesswork about why a command did not appear.
    const connected = Boolean(interaction.client?.isReady?.());
    const missing = [];
    if (!env.clientSecret) missing.push('DISCORD_CLIENT_SECRET');
    if (!env.clientId) missing.push('CLIENT_ID');

    const lines = [
      'The dashboard runs inside the bot process, so this link only opens on the machine that is running PRISM.',
      '',
      `**Address:** ${url}`,
    ];

    if (published) {
      lines.push('', `Published address for everyone else: ${published} (use \`/prism\`).`);
    }
    if (!connected) {
      lines.push('', 'The bot is **not connected to Discord** right now. The dashboard is still up, and activation works from it.');
    }
    if (missing.length) {
      lines.push(
        '',
        `Sign-in needs ${missing.map((name) => `\`${name}\``).join(' and ')} in \`.env\`. Until then the dashboard shows a setup page naming what is missing.`,
      );
    }
    lines.push('', 'On a published host, use `/prism` instead: that link is the public address.');

    const embed = new EmbedBuilder()
      .setColor(missing.length || !connected ? COLORS.warn : COLORS.prism)
      .setTitle('Open the PRISM dashboard')
      .setDescription(lines.join('\n'));

    const buttons = [new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Open dashboard').setURL(url)];
    if (published) {
      buttons.push(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Published dashboard').setURL(published));
    }

    await interaction.reply({
      embeds: [embed],
      components: [new ActionRowBuilder().addComponents(...buttons)],
      flags: MessageFlags.Ephemeral,
    });
  },
};

export const startCommands = [startPrism];
