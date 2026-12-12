// Which rooms a member can see, by Discord's permission algorithm. Permission bits are BigInt.
// Anything missing or failing counts as "cannot see" (fail closed).

export const VIEW_CHANNEL = 1024n;
export const MANAGE_THREADS = 1n << 34n;
export const ADMINISTRATOR = 8n;
export const THREAD_TYPES = [10, 11, 12];
export const PRIVATE_THREAD = 12;

const ALL_BITS = ~0n & 0xffffffffffffffffn;

function bits(value) {
  try {
    return BigInt(value ?? '0');
  } catch {
    return 0n;
  }
}

const has = (permissions, flag) => (permissions & flag) === flag;

/** The member's permissions in the guild, before any channel overwrite. `guild` is GET /guilds/{id}. */
export function basePermissions({ userId, memberRoles, guild }) {
  if (typeof guild?.owner_id === 'string' && guild.owner_id !== '' && guild.owner_id === userId) return ALL_BITS;
  const roles = Array.isArray(guild?.roles) ? guild.roles : [];
  const mine = new Set(Array.isArray(memberRoles) ? memberRoles : []);
  let permissions = 0n;
  for (const role of roles) {
    if (typeof role?.id !== 'string') continue;
    if (role.id === guild.id || mine.has(role.id)) permissions |= bits(role.permissions);
  }
  return has(permissions, ADMINISTRATOR) ? ALL_BITS : permissions;
}

/** Apply a channel's overwrites: @everyone, then all roles (deny, then allow), then the member. */
export function channelPermissions(base, { userId, memberRoles, guildId, overwrites }) {
  if (has(base, ADMINISTRATOR)) return base;
  const list = Array.isArray(overwrites) ? overwrites : [];
  const mine = new Set(Array.isArray(memberRoles) ? memberRoles : []);
  let permissions = base;
  const apply = (deny, allow) => {
    permissions = (permissions & ~deny) | allow;
  };

  const everyone = list.find((o) => o?.id === guildId);
  if (everyone) apply(bits(everyone.deny), bits(everyone.allow));

  let deny = 0n;
  let allow = 0n;
  for (const o of list) {
    if (o?.id !== guildId && mine.has(o?.id)) {
      deny |= bits(o.deny);
      allow |= bits(o.allow);
    }
  }
  apply(deny, allow);

  const member = list.find((o) => o?.id === userId && o.id !== guildId);
  if (member) apply(bits(member.deny), bits(member.allow));
  return permissions & ALL_BITS;
}

// Can the member see this one room's channel? Any failed lookup answers no.
async function canSee({ discord, guild, userId, memberRoles, guildId, channelId }) {
  const channel = await discord.getChannel(channelId);
  if (!channel.ok) return false;
  let source = channel.data ?? {};
  const isThread = THREAD_TYPES.includes(source.type);
  if (isThread) {
    if (typeof source.parent_id !== 'string') return false;
    const parent = await discord.getChannel(source.parent_id);
    if (!parent.ok) return false;
    source = parent.data ?? {};
  }
  const base = basePermissions({ userId, memberRoles, guild });
  const permissions = channelPermissions(base, { userId, memberRoles, guildId, overwrites: source.permission_overwrites });
  if (!has(permissions, VIEW_CHANNEL)) return false;
  if (isThread && channel.data.type === PRIVATE_THREAD && !has(permissions, MANAGE_THREADS)) {
    return (await discord.getThreadMember(channelId, userId)).ok === true;
  }
  return true;
}

/** Split rooms into the ones the caller can see and a count of the others. */
export async function visibleRooms({ discord, interaction, rooms }) {
  const guildId = interaction.guild_id;
  const userId = interaction.member?.user?.id;
  const memberRoles = interaction.member?.roles ?? [];
  if (has(bits(interaction.member?.permissions), ADMINISTRATOR)) return { visible: rooms, hidden: 0 };

  const here = rooms.filter((room) => room.channelId === interaction.channel_id);
  const others = rooms.filter((room) => room.channelId !== interaction.channel_id);
  const seen = new Set(here);
  if (others.length > 0) {
    const result = await discord.getGuild(guildId);
    if (result.ok && result.data) {
      const guild = { ...result.data, id: result.data.id ?? guildId };
      const checks = await Promise.all(
        others.map((room) =>
          canSee({ discord, guild, userId, memberRoles, guildId, channelId: room.channelId }).catch((err) => {
            console.error(`visibility check failed: ${err?.message ?? err}`);
            return false;
          }),
        ),
      );
      others.forEach((room, i) => {
        if (checks[i]) seen.add(room);
      });
    }
  }
  const visible = rooms.filter((room) => seen.has(room));
  return { visible, hidden: rooms.length - visible.length };
}
