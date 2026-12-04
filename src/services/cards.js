/**
 * Styled cards: welcome, rules, schedule and announcement embeds.
 *
 * Every builder here is pure: it turns a config plus some live guild facts into
 * a Discord payload, and does not send it. That is what makes the dashboard's
 * "Preview" button honest: the preview and the real post call the same function,
 * so what an owner sees is exactly what a member will see.
 *
 * The font, layout and spacing of an embed belong to Discord. What this file can
 * honestly control is the accent colour, the badge, the field layout and what
 * text is included, so that is all a theme sets.
 */
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
} from 'discord.js';
import { accentToInt, moduleTheme, themeByKey } from './presets.js';

const MAX_TITLE = 256;
const MAX_DESCRIPTION = 4096;
const MAX_FIELD_VALUE = 1024;
const MAX_FIELDS = 25;
const MAX_LINKS = 5;
const MAX_SCHEDULE_ROWS = 20;

const clip = (value, max) => String(value ?? '').slice(0, max);

/** Fill the placeholders a card supports. */
export function fillCardText(template, { guild, member, count } = {}) {
  const name = member?.user?.username ?? member?.username ?? 'there';
  return String(template ?? '')
    .replaceAll('{user}', member?.id ? `<@${member.id}>` : name)
    .replaceAll('{mention}', member?.id ? `<@${member.id}>` : name)
    .replaceAll('{name}', name)
    .replaceAll('{tag}', member?.user?.tag ?? name)
    .replaceAll('{server}', guild?.name ?? 'the server')
    .replaceAll('{count}', String(count ?? guild?.memberCount ?? 0));
}

const safeUrl = (value) => {
  const url = String(value ?? '').trim();
  return /^https?:\/\//i.test(url) ? url.slice(0, 512) : null;
};

const badgeText = (theme, label) => {
  const style = theme?.badge ? theme : themeByKey('prism');
  return `${style.badge ?? '◆'} ${label}`.slice(0, 256);
};

/**
 * The welcome card shown on join.
 *
 * Fields rather than one long description because a welcome is scanned, not read:
 * the member count and the onboarding links should be findable at a glance.
 */
export function buildWelcomeCard({ guild, member, config, count = null }) {
  const card = config?.cards?.welcome ?? {};
  const theme = moduleTheme(config, 'welcome');
  const members = count ?? guild?.memberCount ?? 0;

  const embed = new EmbedBuilder()
    .setColor(accentToInt(theme.accent))
    .setTitle(clip(fillCardText(card.title, { guild, member, count: members }) || `Welcome to ${guild?.name ?? 'the server'}`, MAX_TITLE))
    .setDescription(clip(fillCardText(card.body, { guild, member, count: members }), MAX_DESCRIPTION));

  if (card.showAvatar !== false) {
    const avatar = member?.user?.displayAvatarURL?.({ size: 256 }) ?? null;
    if (avatar) embed.setThumbnail(avatar);
  }

  if (card.showMemberCount !== false) {
    embed.addFields({ name: 'Member', value: `#${members}`, inline: true });
  }

  const links = (Array.isArray(card.links) ? card.links : [])
    .map((entry) => ({ label: clip(entry?.label, 60), url: safeUrl(entry?.url) }))
    .filter((entry) => entry.label && entry.url)
    .slice(0, MAX_LINKS);
  if (links.length) {
    embed.addFields({
      name: 'Start here',
      value: links.map((entry) => `[${entry.label}](${entry.url})`).join('\n'),
    });
  }

  embed.setFooter({ text: `${theme.name} theme` });

  const components = [];
  if (links.length) {
    const buttons = links.map((entry) =>
      new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(entry.label).setURL(entry.url),
    );
    components.push(new ActionRowBuilder().addComponents(...buttons.slice(0, 5)));
  }

  return { embeds: [embed], ...(components.length ? { components } : {}) };
}

/**
 * The rules card.
 *
 * Rules come from the stored `rules.confirmed` list when there is one, because
 * that list is what the bot actually enforces; using the raw channel text would
 * publish rules it cannot back up. A server with no confirmed rules gets its own
 * manual list, which is the `cards.rules.lines` field.
 */
export function buildRulesCard({ guild, config }) {
  const card = config?.cards?.rules ?? {};
  const theme = moduleTheme(config, 'rules');

  const confirmed = (config?.rules?.confirmed ?? []).filter((entry) => entry?.text);
  const manual = (Array.isArray(card.lines) ? card.lines : []).map((line) => String(line ?? '').trim()).filter(Boolean);

  const source = confirmed.length
    ? confirmed.map((entry) => ({ text: entry.text, title: entry.title ?? null }))
    : manual.map((text, index) => ({ text, title: `Rule ${index + 1}` }));

  const numbered = card.numbered !== false;
  const body = source.length
    ? source
        .map((entry, index) => (numbered ? `**${index + 1}.** ${entry.text}` : `• ${entry.text}`))
        .join('\n\n')
    : 'No rules have been set yet.';

  const embed = new EmbedBuilder()
    .setColor(accentToInt(theme.accent))
    .setTitle(badgeText(theme, clip(card.title || 'Server rules', MAX_TITLE)))
    .setDescription(clip(`${card.intro ? `${card.intro}\n\n` : ''}${body}`, MAX_DESCRIPTION));

  if (card.footer) embed.setFooter({ text: clip(card.footer, 2048) });

  return { embeds: [embed] };
}

/** One schedule row, e.g. "Monday" / "20:00 — Movie night". */
function scheduleFields(entries) {
  return entries
    .map((entry) => ({
      day: clip(entry?.day, 32).trim(),
      time: clip(entry?.time, 32).trim(),
      activity: clip(entry?.activity, 900).trim(),
      tag: clip(entry?.tag, 32).trim(),
    }))
    .filter((entry) => entry.day && entry.activity)
    .slice(0, MAX_SCHEDULE_ROWS);
}

/**
 * The weekly schedule card.
 *
 * One field per day, with the entries for that day under it. Field values cap at
 * 1,024 characters, so a day with a dozen events is truncated rather than
 * rejected; the count is shown so the reader knows.
 */
export function buildScheduleCard({ guild, config }) {
  const card = config?.cards?.schedule ?? {};
  const theme = moduleTheme(config, 'schedule');
  const rows = scheduleFields(card.entries);

  const byDay = new Map();
  for (const row of rows) {
    if (!byDay.has(row.day)) byDay.set(row.day, []);
    byDay.get(row.day).push(row);
  }

  const embed = new EmbedBuilder()
    .setColor(accentToInt(theme.accent))
    .setTitle(badgeText(theme, clip(card.title || 'This week', MAX_TITLE)))
    .setDescription(
      rows.length
        ? `Times are in **${clip(card.timezone || 'UTC', 32)}**.`
        : 'Nothing is scheduled yet. Add days and activities from the dashboard or with `/schedule-card`.',
    );

  let fieldCount = 0;
  for (const [day, entries] of byDay) {
    if (fieldCount >= MAX_FIELDS) break;
    const value = entries
      .map((entry) => `\`${entry.time || '--:--'}\` ${entry.activity}${entry.tag ? ` · ${entry.tag}` : ''}`)
      .join('\n');
    embed.addFields({ name: clip(day, 256), value: clip(value, MAX_FIELD_VALUE) });
    fieldCount += 1;
  }

  if (rows.length) embed.setFooter({ text: `${rows.length} ${rows.length === 1 ? 'entry' : 'entries'} · ${theme.name}` });

  return { embeds: [embed] };
}

/**
 * An announcement card.
 *
 * The ping is a separate `content` string, not part of the embed: a role mention
 * inside an embed does not notify anyone, which is the sort of quiet bug that
 * makes an announcement look broken.
 */
export function buildAnnouncementCard({ guild, config, title, body, author = null }) {
  const card = config?.cards?.announcements ?? {};
  const theme = moduleTheme(config, 'announcements');

  const embed = new EmbedBuilder()
    .setColor(accentToInt(theme.accent))
    .setTitle(badgeText(theme, clip(title || card.title || 'Announcement', MAX_TITLE)))
    .setDescription(clip(body || 'Nothing to announce yet.', MAX_DESCRIPTION))
    .setTimestamp();

  if (author) embed.setFooter({ text: `Posted by ${clip(author, 100)}` });

  const ping = config?.cards?.announcements?.pingRoleId
    ? `<@&${config.cards.announcements.pingRoleId}>`
    : '';

  return {
    content: ping || undefined,
    embeds: [embed],
    allowedMentions: { roles: ping ? [config.cards.announcements.pingRoleId] : [] },
  };
}

/** A level-up notification, themed by the leveling palette. */
export function buildLevelUpCard({ guild, member, level, config }) {
  const theme = moduleTheme(config, 'leveling');
  const embed = new EmbedBuilder()
    .setColor(accentToInt(theme.accent))
    .setDescription(`${theme.badge} <@${member?.id ?? member}> reached **level ${level}**.`)
    .setThumbnail(member?.user?.displayAvatarURL?.({ size: 128 }) ?? null);

  return { embeds: [embed], allowedMentions: { users: member?.id ? [member.id] : [] } };
}

/**
 * The dashboard preview.
 *
 * Rendered as HTML rather than an image, because the bot has no image pipeline.
 * It mirrors the embed's real limits: the accent bar, the title, the description
 * and the fields appear in the same order Discord draws them.
 *
 * The "preview only" line is unconditional: every caller is a preview, and a
 * preview that does not say so is the thing that makes an owner think they saved.
 */
export function cardPreviewHtml(payload) {
  const embed = payload?.embeds?.[0];
  const json = embed?.toJSON ? embed.toJSON() : embed ?? {};
  const esc = (value) =>
    String(value ?? '').replace(/[&<>"']/g, (char) => {
      const map = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
      return map[char];
    });
  // Discord renders a bare hex; `null` means "no accent bar at all".
  const accent = typeof json.color === 'number' ? `#${json.color.toString(16).padStart(6, '0')}` : '#4f545c';

  const fields = (json.fields ?? [])
    .map(
      (field) => `<div class="dc-field"><div class="dc-field-name">${esc(field.name)}</div>
      <div class="dc-field-value">${esc(field.value).replaceAll('\n', '<br>')}</div></div>`,
    )
    .join('');

  const thumbnail = json.thumbnail?.url
    ? `<img class="dc-thumb" src="${esc(json.thumbnail.url)}" alt="">`
    : '';

  return `<div class="dc-msg">
  <div class="dc-embed" style="border-left-color:${accent}">
    ${thumbnail}
    <div class="dc-body">
      ${json.title ? `<div class="dc-title">${esc(json.title)}</div>` : ''}
      ${json.description ? `<div class="dc-desc">${esc(json.description).replaceAll('\n', '<br>')}</div>` : ''}
      ${fields ? `<div class="dc-fields">${fields}</div>` : ''}
      ${json.footer?.text ? `<div class="dc-footer">${esc(json.footer.text)}</div>` : ''}
    </div>
  </div>
  ${payload?.content ? `<div class="dc-content">${esc(payload.content)}</div>` : ''}
</div><p class="muted" style="font-size:12px;margin:8px 0 0">Preview only. Nothing has been saved or posted.</p>`;
}
