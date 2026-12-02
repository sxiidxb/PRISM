/** Fill {user}, {name}, {tag}, {server}, {count} in welcome/goodbye messages. */
export function applyTemplate(template, { guild, member }) {
  return String(template ?? '')
    .replaceAll('{user}', `<@${member.id}>`)
    .replaceAll('{mention}', `<@${member.id}>`)
    .replaceAll('{name}', member.user.username)
    .replaceAll('{tag}', member.user.tag)
    .replaceAll('{server}', guild.name)
    .replaceAll('{count}', String(guild.memberCount));
}
