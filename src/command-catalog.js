// Command catalog for the dashboard Commands page.
//
// Single source of truth for every owner command the dashboard can
// run: prefix commands (routed through commands.js route() exactly
// as if typed in Discord) plus the slash-only surface (/token,
// /config, /setup, /aikey, /mybot). Each entry declares its form
// fields; buildCommandLine() turns field values into the exact
// command line the real handler parses, so dashboard execution
// never duplicates command logic.
//
// Field kinds:
//   bot      select of pool bots (value = label)
//   user     select of known users (value = id -> <@id>)
//   channel  select of text channels (value = id -> <#id>)
//   voice    select of voice channels (value = id -> <#id>)
//   server   select of servers (value = guild id, raw)
//   group    select of groups (value = name)
//   select   fixed options
//   text / number / password / textarea   free input, raw
//
// Entries with `action` run a dashboard action instead of a
// command line (token add/bulk: secrets never travel inside a
// command string, so they use the dedicated token actions).

const A = (key, label, kind, extra = {}) => ({ key, label, kind, ...extra });
const req = { required: true };
const onOff = ['', 'on', 'off'];

export const COMMAND_GROUPS = Object.freeze([
  'Pool', 'Chat', 'Voice', 'Bots', 'Config', 'People',
  'Server', 'Access', 'Free APIs', 'System'
]);

export const COMMAND_CATALOG = Object.freeze([
  // --- Pool (/token slash + status) --------------------------------
  { id: 'token-add', name: '/token add', group: 'Pool', action: 'addBot',
    desc: 'Add a bot token and bring it online', usage: '/token add <token> [label]',
    args: [A('token', 'Bot token', 'password', req),
      A('label', 'Label (optional)', 'text')] },
  { id: 'token-bulk', name: '/token bulk', group: 'Pool', action: 'tokenBulk',
    desc: 'Add many bot tokens at once', usage: '/token bulk <tokens...>',
    args: [A('tokens', 'Tokens (one per line)', 'textarea', req)] },
  { id: 'token-list', name: '/token list', group: 'Pool',
    desc: 'Show the pool', usage: '/token list', template: '!token list', args: [] },
  { id: 'token-remove', name: '/token remove', group: 'Pool', danger: true,
    desc: 'Delete a bot from the pool', usage: '/token remove <label>',
    template: '!token remove {bot}', args: [A('bot', 'Bot', 'bot', req)] },
  { id: 'token-off', name: '/token off', group: 'Pool',
    desc: 'Take a bot offline', usage: '/token off <label>',
    template: '!token off {bot}', args: [A('bot', 'Bot', 'bot', req)] },
  { id: 'token-on', name: '/token on', group: 'Pool',
    desc: 'Bring a stored bot back online', usage: '/token on <label>',
    template: '!token on {bot}', args: [A('bot', 'Bot', 'bot', req)] },
  { id: 'token-nuke', name: '/token nuke', group: 'Pool', danger: true,
    desc: 'Disconnect every bot', usage: '/token nuke',
    template: '!token nuke', args: [] },
  { id: 'token-summon', name: '/token summon', group: 'Pool',
    desc: 'Pull one bot into a voice channel', usage: '/token summon <label>',
    template: '!token summon {bot} {voice}',
    args: [A('bot', 'Bot', 'bot', req),
      A('voice', 'Voice channel (blank = your vc)', 'voice')] },
  { id: 'token-chat', name: '/token chat', group: 'Pool',
    desc: 'Pin a bot to talk to a person here', usage: '/token chat <user> [label] [turns]',
    template: '!token chat {user} {bot} {turns}',
    args: [A('user', 'User', 'user', req), A('bot', 'Bot (optional)', 'bot'),
      A('turns', 'Turns', 'number')] },
  { id: 'token-convo', name: '/token convo', group: 'Pool',
    desc: 'Bots talk to each other in chat', usage: '/token convo [turns] [topic]',
    template: '!token convo {turns} {topic}',
    args: [A('turns', 'Turns', 'number'), A('topic', 'Topic', 'text')] },
  { id: 'token-react', name: '/token react', group: 'Pool',
    desc: 'Bots react to a message', usage: '/token react <emoji> [count] [message_id]',
    template: '!token react {emoji} {count} {messageId}',
    args: [A('emoji', 'Emoji', 'text', req), A('count', 'How many bots', 'number'),
      A('messageId', 'Message ID (blank = latest)', 'text')] },
  { id: 'token-autojoin', name: '/token autojoin', group: 'Pool',
    desc: 'Bots wander into a voice channel on their own',
    usage: '/token autojoin [channel] [min] [max]',
    template: '!token autojoin {voice} {min} {max}',
    args: [A('voice', 'Voice channel (blank = off)', 'voice'),
      A('min', 'Min bots', 'number'), A('max', 'Max bots', 'number')] },
  { id: 'token-mode', name: '/token mode', group: 'Pool',
    desc: 'Channel behavior mode here',
    usage: '/token mode interact|reply|react|autochat|vibe|off',
    template: '!token mode {mode} {level}',
    args: [A('mode', 'Mode', 'select', { ...req,
      options: ['interact', 'reply', 'react', 'autochat', 'vibe', 'off'] }),
      A('level', 'Vibe level (vibe only)', 'select',
        { options: ['', 'chill', 'normal', 'chaotic'] })] },
  { id: 'status', name: '!status', group: 'Pool', desc: 'Pool status',
    usage: '!status', template: '!status', args: [] },
  { id: 'names', name: '!names', group: 'Pool',
    desc: 'Every name that wakes each bot', usage: '!names',
    template: '!names', args: [] },
  { id: 'quiet', name: '!quiet', group: 'Pool', danger: true,
    desc: 'Panic: everything stops, bots stay online', usage: '!quiet',
    template: '!quiet', args: [] },
  { id: 'reset', name: '!reset', group: 'Pool', danger: true,
    desc: 'Reset channel modes', usage: '!reset', template: '!reset', args: [] },

  // --- Chat ---------------------------------------------------------
  { id: 'help', name: '!help', group: 'Chat', desc: 'Full command list',
    usage: '!help', template: '!help', args: [] },
  { id: 'interact', name: '!interact', group: 'Chat',
    desc: 'People can wake/mention/reply to bots here',
    usage: '!interact [on|off|all on|all off]', template: '!interact {mode}',
    args: [A('mode', 'Mode', 'select',
      { options: ['', 'on', 'off', 'all on', 'all off'] })] },
  { id: 'ai', name: '!ai', group: 'Chat', desc: 'Ambient AI chime-ins here',
    usage: '!ai [off]', template: '!ai {mode}',
    args: [A('mode', 'Mode', 'select', { options: ['', 'on', 'off'] })] },
  { id: 'replymode', name: '!replymode', group: 'Chat',
    desc: 'Bots chime in on people here', usage: '!replymode [off]',
    template: '!replymode {mode}',
    args: [A('mode', 'Mode', 'select', { options: ['', 'on', 'off'] })] },
  { id: 'reactmode', name: '!reactmode', group: 'Chat',
    desc: 'Bots react to people here', usage: '!reactmode [off]',
    template: '!reactmode {mode}',
    args: [A('mode', 'Mode', 'select', { options: ['', 'on', 'off'] })] },
  { id: 'autochat', name: '!autochat', group: 'Chat',
    desc: 'Bots talk to each other here', usage: '!autochat [on|off|auto]',
    template: '!autochat {mode}',
    args: [A('mode', 'Mode', 'select', { options: ['', 'on', 'off', 'auto'] })] },
  { id: 'vibe', name: '!vibe', group: 'Chat', desc: 'Channel energy + meanness',
    usage: '!vibe chill|normal|chaotic', template: '!vibe {level}',
    args: [A('level', 'Level', 'select',
      { ...req, options: ['chill', 'normal', 'chaotic'] })] },
  { id: 'speed', name: '!speed', group: 'Chat', desc: 'Chat speed',
    usage: '!speed slow|normal|fast|instant|<0.25-4> [global|reset]',
    template: '!speed {scope} {value}',
    args: [A('scope', 'Scope', 'select', { options: ['', 'global'] }),
      A('value', 'Speed', 'select',
        { options: ['', 'slow', 'normal', 'fast', 'instant', 'reset'] })] },
  { id: 'rate', name: '!rate', group: 'Chat', desc: 'Ambient reply rate here',
    usage: '!rate <0.02-1>', template: '!rate {value}',
    args: [A('value', 'Rate 0.02-1', 'number', req)] },
  { id: 'chat', name: '!chat', group: 'Chat',
    desc: 'Pin a bot to talk to a person', usage: '!chat [@user] [label]',
    template: '!chat {user} {bot}',
    args: [A('user', 'User', 'user'), A('bot', 'Bot', 'bot')] },
  { id: 'endchat', name: '!endchat', group: 'Chat', desc: 'End a pinned chat',
    usage: '!endchat', template: '!endchat', args: [] },
  { id: 'convo', name: '!convo', group: 'Chat',
    desc: 'Bots hold a conversation here', usage: '!convo [turns] [topic]',
    template: '!convo {turns} {topic}',
    args: [A('turns', 'Turns', 'number'), A('topic', 'Topic', 'text')] },
  { id: 'stopconvo', name: '!stopconvo', group: 'Chat',
    desc: 'Stop the conversation here', usage: '!stopconvo',
    template: '!stopconvo', args: [] },
  { id: 'pack', name: '!pack', group: 'Chat', desc: 'Whole army roasts a person',
    usage: '!pack @user [rounds] [vc]', template: '!pack {user} {rounds} {vc}',
    args: [A('user', 'Target', 'user', req), A('rounds', 'Rounds', 'number'),
      A('vc', 'Aloud in their vc?', 'select', { options: ['', 'vc'] })] },
  { id: 'react', name: '!react', group: 'Chat', desc: 'Bots react here',
    usage: '!react [emoji]', template: '!react {emoji}',
    args: [A('emoji', 'Emoji', 'text')] },
  { id: 'repeat', name: '!repeat', group: 'Chat',
    desc: 'Bots randomly repeat people', usage: '!repeat [global] mode off|twist|exact|random [rate]',
    template: '!repeat {scope} {mode} {rate}',
    args: [A('scope', 'Scope', 'select', { options: ['', 'global'] }),
      A('mode', 'Mode', 'select',
        { options: ['', 'mode off', 'mode twist', 'mode exact', 'mode random'] }),
      A('rate', 'Rate (0.5 or 50%)', 'text')] },
  { id: 'welcome', name: '!welcome', group: 'Chat', desc: 'Welcome squad',
    usage: '!welcome [#channel|on|off|test|reset]',
    template: '!welcome {target}',
    args: [A('target', 'Action / channel', 'select',
      { options: ['', 'on', 'off', 'test', 'reset'] }),
      A('channel', 'Or pin channel (overrides)', 'channel')] },
  { id: 'ragebait', name: '!ragebait', group: 'Chat',
    desc: 'Bots get angered and crash out', usage: '!ragebait on|off|rate <0.1-3>|status',
    template: '!ragebait {mode} {rate}',
    args: [A('mode', 'Mode', 'select',
      { options: ['', 'on', 'off', 'rate', 'status'] }),
      A('rate', 'Rate (rate mode)', 'number')] },
  { id: 'trend', name: '!trend', group: 'Chat', desc: 'Owner trends',
    usage: '!trend add <text> · list · remove <n>',
    template: '!trend {mode} {text}',
    args: [A('mode', 'Mode', 'select', { options: ['list', 'add', 'remove'] }),
      A('text', 'Text / number', 'text')] },
  { id: 'slang', name: '!slang', group: 'Chat', desc: 'Learned server slang',
    usage: '!slang [list|approve <phrase>|reject <phrase>|add <phrase>]',
    template: '!slang {mode} {phrase}',
    args: [A('mode', 'Mode', 'select',
      { options: ['', 'list', 'approve', 'reject', 'add'] }),
      A('phrase', 'Phrase', 'text')] },

  // --- Voice --------------------------------------------------------
  { id: 'jvc', name: '!jvc', group: 'Voice',
    desc: 'Bots join your voice channel', usage: '!jvc [n]',
    template: '!jvc {n} {voice}',
    args: [A('n', 'How many', 'number'),
      A('voice', 'Voice channel (blank = your vc)', 'voice')] },
  { id: 'summon', name: '!summon', group: 'Voice',
    desc: 'Pull one bot to voice', usage: '!summon <label>',
    template: '!summon {bot} {voice}',
    args: [A('bot', 'Bot', 'bot', req),
      A('voice', 'Voice channel (blank = your vc)', 'voice')] },
  { id: 'leave', name: '!leave', group: 'Voice', desc: 'Bots leave voice',
    usage: '!leave', template: '!leave', args: [] },
  { id: 'jtc', name: '!jtc', group: 'Voice', desc: 'Join-to-create lobby',
    usage: '!jtc <#voice> [min] [max] · group <name|none> · off',
    template: '!jtc {target} {min} {max}',
    args: [A('target', 'Lobby / action', 'voice'),
      A('mode', 'Or action', 'select', { options: ['', 'off', 'show'] }),
      A('min', 'Min bots', 'number'), A('max', 'Max bots', 'number')] },
  { id: 'vcfollow', name: '!vcfollow', group: 'Voice',
    desc: 'Bots follow you between voice channels', usage: '!vcfollow [off]',
    template: '!vcfollow {mode}',
    args: [A('mode', 'Mode', 'select', { options: ['', 'off'] })] },
  { id: 'vcmute', name: '!vcmute', group: 'Voice', desc: 'Mute bots in voice',
    usage: '!vcmute', template: '!vcmute', args: [] },
  { id: 'vcunmute', name: '!vcunmute', group: 'Voice',
    desc: 'Unmute bots in voice', usage: '!vcunmute',
    template: '!vcunmute', args: [] },
  { id: 'vcjoin', name: '!vcjoin', group: 'Voice',
    desc: 'Bots join voice on their own',
    usage: '!vcjoin auto on|off · min <humans> · max <bots> · status',
    template: '!vcjoin {mode} {value}',
    args: [A('mode', 'Mode', 'select',
      { options: ['', 'auto on', 'auto off', 'min', 'max', 'status'] }),
      A('value', 'Value (min/max)', 'number')] },
  { id: 'listen', name: '!listen', group: 'Voice', desc: 'Voice ears (STT)',
    usage: '!listen <label|all|off|<label> off>', template: '!listen {target} {mode}',
    args: [A('target', 'Bot / all / off', 'bot', { options: ['all', 'off'] }),
      A('mode', 'Off for that bot?', 'select', { options: ['', 'off'] })] },
  { id: 'voicetest', name: '!voicetest', group: 'Voice',
    desc: 'Voice pipeline diagnostic with stages',
    usage: '!voicetest [label]', template: '!voicetest {bot}',
    args: [A('bot', 'Bot (blank = first online)', 'bot')] },
  { id: 'say', name: '!say', group: 'Voice', desc: 'Bot speaks words in voice',
    usage: '!say <label> <words>', template: '!say {bot} {words}',
    args: [A('bot', 'Bot', 'bot', req), A('words', 'Words', 'text', req)] },
  { id: 'mock', name: '!mock', group: 'Voice', desc: 'Mock-speak in voice',
    usage: '!mock [words]', template: '!mock {words}',
    args: [A('words', 'Words (blank = last said)', 'text')] },
  { id: 'voice', name: '!voice', group: 'Voice', desc: 'Per-bot voice profile',
    usage: '!voice quality [pristine|balanced|fast] · engine [own|google|auto] · list · <bot> [pitch|rate|lang|variant|energy|pause <v>|preset <name>|test [words]]',
    template: '!voice {bot} {setting} {value}',
    args: [A('bot', 'Bot (blank = list)', 'bot'),
      A('setting', 'Setting', 'select', { options: ['', 'pitch', 'rate',
        'lang', 'variant', 'energy', 'pause', 'preset', 'test'] }),
      A('value', 'Value / test words', 'text')] },
  { id: 'pitch', name: '!pitch', group: 'Voice', desc: 'Bot voice pitch',
    usage: '!pitch <bot> <0.7-1.4>', template: '!pitch {bot} {value}',
    args: [A('bot', 'Bot', 'bot', req), A('value', 'Pitch 0.7-1.4', 'number', req)] },
  { id: 'speak', name: '!speak', group: 'Voice',
    desc: 'Read replies aloud here', usage: '!speak on|off',
    template: '!speak {mode}',
    args: [A('mode', 'Mode', 'select', { options: ['', 'on', 'off'] })] },

  // --- Bots ---------------------------------------------------------
  { id: 'rename', name: '!rename', group: 'Bots',
    desc: 'Rename a bot (visible nickname)', usage: '!rename <old|@bot> <new name...>',
    template: '!rename {bot} {name}',
    args: [A('bot', 'Bot', 'bot', req), A('name', 'New name / reset', 'text', req)] },
  { id: 'pfp', name: '!pfp', group: 'Bots', desc: 'Bot profile picture',
    usage: '!pfp <bot|all> <image-url|reset>', template: '!pfp {bot} {url}',
    args: [A('bot', 'Bot', 'bot', { ...req, options: ['all'] }),
      A('url', 'Image URL / reset', 'text', req)] },
  { id: 'presence', name: '!presence', group: 'Bots',
    desc: 'Statuses rotation', usage: '!presence [on|off|shuffle|<bot> <status...>|<bot> auto]',
    template: '!presence {mode} {bot} {status}',
    args: [A('mode', 'Mode', 'select', { options: ['', 'on', 'off', 'shuffle'] }),
      A('bot', 'Bot (pin status)', 'bot'), A('status', 'Status / auto', 'text')] },
  { id: 'sleep', name: '!sleep', group: 'Bots', desc: 'Sleep schedules',
    usage: '!sleep [on|off|<bot> now|<bot> 23-7|<bot> reset]',
    template: '!sleep {mode} {bot} {window}',
    args: [A('mode', 'Mode', 'select', { options: ['', 'on', 'off'] }),
      A('bot', 'Bot', 'bot'), A('window', 'now / 23-7 / reset', 'text')] },
  { id: 'wake', name: '!wake', group: 'Bots', desc: 'Wake a bot',
    usage: '!wake <bot|all>', template: '!wake {bot}',
    args: [A('bot', 'Bot', 'bot', { ...req, options: ['all'] })] },
  { id: 'schedule', name: '!schedule', group: 'Bots', desc: 'On-duty hours',
    usage: '!schedule <bot> 18-2|always|off|clear · list · guard off|on',
    template: '!schedule {bot} {window}',
    args: [A('bot', 'Bot / list / guard', 'bot', { options: ['list', 'guard'] }),
      A('window', '18-2 / always / off / clear / on', 'text')] },
  { id: 'personality', name: '!personality', group: 'Bots',
    desc: 'Archetype, traits, dialect',
    usage: '!personality [list|<bot> [<archetype>|set <trait> <value>|reroll]]',
    template: '!personality {bot} {setting}',
    args: [A('bot', 'Bot (blank = list)', 'bot'),
      A('setting', 'Archetype / set trait value / reroll', 'text')] },
  { id: 'relationships', name: '!relationships', group: 'Bots',
    desc: 'Bot-to-bot relationships', usage: '!relationships [bot]',
    template: '!relationships {bot}', args: [A('bot', 'Bot', 'bot')] },

  // --- Config -------------------------------------------------------
  { id: 'config', name: '!config / /config', group: 'Config',
    desc: 'Config panel (posts panel in selected channel)',
    usage: '!config [page]', template: '!config {page}',
    args: [A('page', 'Page', 'select', { options: ['', 'chat', 'channels',
      'voice', 'presence', 'welcome', 'pack', 'personality', 'activity',
      'progression', 'systems', 'automation', 'groups', 'presets', 'pool'] })] },
  { id: 'preset', name: '!preset', group: 'Config', desc: 'Presets',
    usage: '!preset <name> [guild|global|group <g>] · list · save/load/delete <name>',
    template: '!preset {mode} {name} {scope}',
    args: [A('mode', 'Mode', 'select',
      { options: ['', 'list', 'save', 'load', 'delete'] }),
      A('name', 'Preset name', 'text'),
      A('scope', 'Scope', 'text')] },
  { id: 'group', name: '!group', group: 'Config', desc: 'Squads / groups',
    usage: '!group create/add/remove/list/leader/set/summon/convo/pack/say ...',
    template: '!group {rest}',
    args: [A('rest', 'Arguments (e.g. list · create squad zo jo · leader squad zo)',
      'text')] },
  { id: 'channels', name: '!channels', group: 'Config',
    desc: 'Channel allowlist / blacklist',
    usage: '!channels [list] · allow/deny/blacklist/unblacklist <#ch...> · mode all|allowlist · clear',
    template: '!channels {mode} {channel} {extra}',
    args: [A('mode', 'Mode', 'select', { options: ['', 'list', 'allow',
      'deny', 'blacklist', 'unblacklist', 'mode all', 'mode allowlist',
      'clear'] }),
      A('channel', 'Channel', 'channel'),
      A('extra', 'Extra channels (mentions/ids)', 'text')] },
  { id: 'systems', name: '!systems', group: 'Config', desc: 'System kill switches',
    usage: '!systems [list|<key> on|off]', template: '!systems {key} {mode}',
    args: [A('key', 'System key (blank = list)', 'text'),
      A('mode', 'Mode', 'select', { options: onOff })] },
  { id: 'activity', name: '!activity', group: 'Config', desc: 'Activity engine',
    usage: '!activity [on|off|status]', template: '!activity {mode}',
    args: [A('mode', 'Mode', 'select', { options: ['', 'on', 'off', 'status'] })] },
  { id: 'events', name: '!events', group: 'Config', desc: 'Server events',
    usage: '!events [list|on|off|start <type>|end]',
    template: '!events {mode} {type}',
    args: [A('mode', 'Mode', 'select',
      { options: ['', 'list', 'on', 'off', 'start', 'end'] }),
      A('type', 'Event type (start)', 'text')] },
  { id: 'engine', name: '!engine', group: 'Config', desc: 'Local engine status',
    usage: '!engine [status]', template: '!engine {mode}',
    args: [A('mode', 'Mode', 'select', { options: ['', 'status'] })] },

  // --- People -------------------------------------------------------
  { id: 'profile', name: '!profile', group: 'People', desc: 'User profile / XP',
    usage: '!profile [@user]', template: '!profile {user}',
    args: [A('user', 'User', 'user')] },
  { id: 'leaderboard', name: '!leaderboard', group: 'People',
    desc: 'XP / clout / streak board', usage: '!leaderboard [xp|clout|streak]',
    template: '!leaderboard {kind}',
    args: [A('kind', 'Kind', 'select', { options: ['', 'xp', 'clout', 'streak'] })] },
  { id: 'checkin', name: '!checkin', group: 'People', desc: 'Daily check-in',
    usage: '!checkin', template: '!checkin', args: [] },
  { id: 'memory', name: '!memory', group: 'People',
    desc: 'Long-term memory of a user', usage: '!memory @user',
    template: '!memory {user}', args: [A('user', 'User', 'user', req)] },
  { id: 'receipts', name: '!receipts', group: 'People',
    desc: 'Receipts on a user', usage: '!receipts @user · clear @user',
    template: '!receipts {mode} {user}',
    args: [A('mode', 'Mode', 'select', { options: ['', 'clear'] }),
      A('user', 'User', 'user', req)] },

  // --- Server / access ----------------------------------------------
  { id: 'setup', name: '!setup / /setup', group: 'Access',
    desc: 'Server setup steps + army invite links',
    usage: '!setup · !setup prompt off|on', template: '!setup {mode}',
    args: [A('mode', 'Mode', 'select',
      { options: ['', 'prompt on', 'prompt off'] })] },
  { id: 'aikey', name: '!aikey / /aikey', group: 'Access',
    desc: 'Per-server free AI key (set via private modal in Discord)',
    usage: '!aikey [status|test|remove [groq|gemini]]',
    template: '!aikey {mode} {provider}',
    args: [A('mode', 'Mode', 'select',
      { options: ['', 'status', 'test', 'remove'] }),
      A('provider', 'Provider', 'select', { options: ['', 'groq', 'gemini'] })] },
  { id: 'mybot', name: '!mybot / /mybot', group: 'Access',
    desc: 'Server owner own bots (add via private modal in Discord)',
    usage: '!mybot · !mybot remove <name>', template: '!mybot {mode} {name}',
    args: [A('mode', 'Mode', 'select', { options: ['', 'list', 'remove'] }),
      A('name', 'Bot name (remove)', 'text')] },
  { id: 'whitelist', name: '!whitelist', group: 'Access',
    desc: 'Server access whitelist',
    usage: '!whitelist list · approve|deny|remove <guildId>',
    template: '!whitelist {mode} {server}',
    args: [A('mode', 'Mode', 'select',
      { options: ['list', 'approve', 'deny', 'remove'] }),
      A('server', 'Server', 'server')] },
  { id: 'migrate', name: '!migrate / /migrate', group: 'Access',
    desc: 'Invite-DM campaign: DM members the new server invite '
      + '(no kicks; dry-run first; Migration page has the flow)',
    usage: '!migrate setinvite <invite> · setmessage <msg> · '
      + 'preview|dry-run · startdm --confirm "<exact old server '
      + 'name>" · stopdm · status · bots · log [sent|skipped|'
      + 'failed] · addbot · help',
    template: '!migrate {mode} {invite} {message}',
    args: [A('mode', 'Mode', 'select',
      { options: ['help', 'status', 'preview', 'dry-run',
        'setinvite', 'setmessage', 'bots', 'log', 'pause',
        'resume', 'stopdm', 'addbot'] }),
      A('invite', 'New server invite (setinvite/preview)', 'text'),
      A('message', 'DM message ({invite} {server} {user})',
        'textarea')] },
  { id: 'setinvite', name: '!setinvite', group: 'Access',
    desc: 'Migration: set the new server invite for this server',
    usage: '!setinvite <invite>',
    template: '!setinvite {invite}',
    args: [A('invite', 'New server invite', 'text', req)] },
  { id: 'setmessage', name: '!setmessage', group: 'Access',
    desc: 'Migration: set the invite DM message (invite auto-appended)',
    usage: '!setmessage <message>',
    template: '!setmessage {message}',
    args: [A('message', 'DM message', 'textarea', req)] },
  { id: 'startdm', name: '!startdm', group: 'Access',
    desc: 'Migration: start the invite-DM campaign '
      + '(no confirm = dry run, sends nothing)',
    usage: '!startdm --confirm "<exact old server name>"',
    template: '!startdm {confirm}',
    args: [A('confirm', 'Confirm: --confirm "Exact Server Name"',
      'text')] },
  { id: 'stopdm', name: '!stopdm', group: 'Access',
    desc: 'Migration: stop the invite-DM campaign now',
    usage: '!stopdm', template: '!stopdm', args: [] },
  { id: 'addbot', name: '!addbot', group: 'Access',
    desc: 'Migration workers: how to add army bots (never paste '
      + 'a token in chat)',
    usage: '!addbot', template: '!addbot', args: [] },

  // --- Free APIs (anyone, no keys; src/free-apis.js) ----------------
  { id: 'weather', name: '!weather', group: 'Free APIs',
    desc: 'Current weather for a place (Open-Meteo)',
    usage: '!weather <place>', template: '!weather {place}',
    args: [A('place', 'Place', 'text', req)] },
  { id: 'sunrise', name: '!sunrise', group: 'Free APIs',
    desc: 'Sunrise + sunset times for a place',
    usage: '!sunrise <place>', template: '!sunrise {place}',
    args: [A('place', 'Place', 'text', req)] },
  { id: 'joke', name: '!joke', group: 'Free APIs',
    desc: 'Safe-mode joke (JokeAPI)',
    usage: '!joke [programming|pun|spooky|christmas]',
    template: '!joke {category}',
    args: [A('category', 'Category', 'select',
      { options: ['', 'programming', 'pun', 'spooky', 'christmas'] })] },
  { id: 'trivia', name: '!trivia', group: 'Free APIs',
    desc: 'Trivia question, answer spoilered (Open Trivia DB)',
    usage: '!trivia', template: '!trivia', args: [] },
  { id: 'define', name: '!define', group: 'Free APIs',
    desc: 'Dictionary definition (Wiktionary)',
    usage: '!define <word>', template: '!define {word}',
    args: [A('word', 'Word', 'text', req)] },
  { id: 'translate', name: '!translate', group: 'Free APIs',
    desc: 'Translate a phrase (MyMemory free lane)',
    usage: '!translate <phrase> to <language>',
    template: '!translate {phrase} to {language}',
    args: [A('phrase', 'Phrase', 'text', req),
      A('language', 'Language', 'text', req)] },
  { id: 'price', name: '!price', group: 'Free APIs',
    desc: 'Crypto price (CoinGecko keyless, cached)',
    usage: '!price <btc|eth|sol|...>', template: '!price {coin}',
    args: [A('coin', 'Coin', 'text', req)] },
  { id: 'convert', name: '!convert', group: 'Free APIs',
    desc: 'Currency conversion (Frankfurter daily rates)',
    usage: '!convert <amount> <USD> to <EUR>',
    template: '!convert {amount} {from} to {to}',
    args: [A('amount', 'Amount', 'number', req),
      A('from', 'From', 'text', req), A('to', 'To', 'text', req)] },
  { id: 'wiki', name: '!wiki', group: 'Free APIs',
    desc: 'Wikipedia summary + link',
    usage: '!wiki <topic>', template: '!wiki {topic}',
    args: [A('topic', 'Topic', 'text', req)] },
  { id: 'fact', name: '!fact', group: 'Free APIs',
    desc: 'Cat / dog / useless fact',
    usage: '!fact [cat|dog|useless]', template: '!fact {kind}',
    args: [A('kind', 'Kind', 'select',
      { options: ['', 'cat', 'dog', 'useless'] })] },
  { id: 'meme', name: '!meme', group: 'Free APIs',
    desc: 'Random safe meme (meme-api, nsfw filtered)',
    usage: '!meme [subreddit]', template: '!meme {subreddit}',
    args: [A('subreddit', 'Subreddit (optional)', 'text')] },
  { id: 'advice', name: '!advice', group: 'Free APIs',
    desc: 'One line of advice (Advice Slip)',
    usage: '!advice', template: '!advice', args: [] },
  { id: 'country', name: '!country', group: 'Free APIs',
    desc: 'Country info: capital, region, money (countries.dev)',
    usage: '!country <name|US>', template: '!country {name}',
    args: [A('name', 'Country', 'text', req)] },
  { id: 'holidays', name: '!holidays', group: 'Free APIs',
    desc: 'Upcoming public holidays (Nager.Date)',
    usage: '!holidays <US|BD|...> [year]',
    template: '!holidays {code} {year}',
    args: [A('code', 'Country code', 'text', req),
      A('year', 'Year (optional)', 'number')] },
  { id: 'apis', name: '!apis', group: 'Free APIs',
    desc: 'List free API groups, commands, on/off state',
    usage: '!apis', template: '!apis', args: [] },

  // --- System -------------------------------------------------------
  { id: 'doctor', name: '!doctor', group: 'System', desc: 'Health diagnostics',
    usage: '!doctor', template: '!doctor', args: [] },
  { id: 'whynot', name: '!whynot', group: 'System',
    desc: 'Why the last message did/didn\'t wake a bot',
    usage: '!whynot [debug]', template: '!whynot {mode}',
    args: [A('mode', 'Mode', 'select', { options: ['', 'debug'] })] },
  { id: 'logs', name: '!logs', group: 'System', desc: 'Recent event logs',
    usage: '!logs [n|errors]', template: '!logs {arg}',
    args: [A('arg', 'Count / errors', 'text')] },
  { id: 'alerts', name: '!alerts', group: 'System',
    desc: 'Owner health DM alerts', usage: '!alerts on|off|test|status',
    template: '!alerts {mode}',
    args: [A('mode', 'Mode', 'select',
      { options: ['', 'on', 'off', 'test', 'status'] })] },
  { id: 'backup', name: '!backup', group: 'System', desc: 'State backups',
    usage: '!backup now|list|restore <id>|confirm <token>|cancel',
    template: '!backup {mode} {id}',
    args: [A('mode', 'Mode', 'select',
      { options: ['list', 'now', 'restore', 'confirm', 'cancel'] }),
      A('id', 'Backup id / confirm token', 'text')] }
]);

export const catalogEntry = (id) =>
  COMMAND_CATALOG.find((e) => e.id === id) ?? null;

// Format one field value into command-line text. Mentions are
// built from validated snowflakes only; anything else is raw text
// (the real handler validates it, same as typed in Discord).
export function formatArgValue(arg, value) {
  const v = String(value ?? '').trim();
  if (!v) return '';
  if ((arg.kind === 'user') && /^\d{5,25}$/.test(v)) return `<@${v}>`;
  if ((arg.kind === 'channel' || arg.kind === 'voice')
    && /^\d{5,25}$/.test(v)) return `<#${v}>`;
  return v;
}

// Entry + field values -> exact command line, or { error } when a
// required field is missing. Optional empty fields drop out.
export function buildCommandLine(entry, values = {}, prefix = '!') {
  if (!entry?.template) return { error: 'not a command entry' };
  let missing = null;
  const byKey = new Map((entry.args ?? []).map((a) => [a.key, a]));
  let line = entry.template.replace(/\{(\w+)\}/g, (_, key) => {
    const arg = byKey.get(key) ?? { key, kind: 'text' };
    const formatted = formatArgValue(arg, values[key]);
    if (!formatted && arg.required) missing = arg.label ?? key;
    return formatted;
  });
  // Special cases where a second field overrides the first slot.
  if (entry.id === 'welcome' && values.channel) {
    line = `${prefix}welcome ${formatArgValue(
      { kind: 'channel' }, values.channel)}`;
  }
  if (entry.id === 'jtc' && values.mode) {
    line = `${prefix}jtc ${String(values.mode).trim()}`;
  }
  if (entry.id === 'sleep' && values.mode) {
    line = `${prefix}sleep ${String(values.mode).trim()}`;
  }
  if (entry.id === 'presence' && values.mode) {
    line = `${prefix}presence ${String(values.mode).trim()}`;
  }
  if (missing) return { error: `${missing} is required` };
  line = line.replace(/\s+/g, ' ').trim();
  if (prefix !== '!' && line.startsWith('!')) {
    line = prefix + line.slice(1);
  }
  return { line };
}

// Dangerous = destructive / hard to undo. Server enforces a
// confirm flag for these regardless of what the client sent.
const DANGEROUS = [
  /^!quiet\b/, /^!reset\b/, /^!token\s+(remove|nuke)\b/,
  /^!backup\s+(restore|confirm)\b/,
  /^!whitelist\s+(deny|remove)\b/,
  /^!group\s+delete\b/, /^!preset\s+(delete|remove)\b/,
  /^!mybot\s+remove\b/, /^!channels\s+clear\b/,
  /^!migrate\s+(startdm|execute|start|run)\b.*--confirm\b/,
  /^!startdm\b.*--confirm\b/
];
export function isDangerousCommand(line, prefix = '!') {
  let text = String(line ?? '').trim().toLowerCase();
  if (prefix !== '!' && text.startsWith(prefix)) {
    text = '!' + text.slice(prefix.length);
  }
  return DANGEROUS.some((re) => re.test(text));
}

// Token material must never ride inside a command string (it would
// land in audit logs / result echoes). Raw !token add|bulk and any
// token-shaped substring are refused; the form uses addBot instead.
const TOKEN_SHAPE_RE =
  /[A-Za-z0-9_-]{20,40}\.[A-Za-z0-9_-]{5,10}\.[A-Za-z0-9_-]{20,60}/;
export function commandSecretProblem(line, prefix = '!') {
  const text = String(line ?? '');
  const p = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (new RegExp(`^\\s*${p}token\\s+(add|bulk)\\b`, 'i').test(text)) {
    return 'use the /token add form — tokens never go in a command line';
  }
  if (TOKEN_SHAPE_RE.test(text)) {
    return 'that looks like a bot token — use the /token add form';
  }
  return null;
}

export const redactCommand = (line) =>
  String(line ?? '').replace(new RegExp(TOKEN_SHAPE_RE, 'g'), '«token»');

// Extract readable text from a Discord message payload (string,
// content, classic embeds, Components V2 containers, builders).
export function payloadToText(payload) {
  if (payload == null) return '';
  if (typeof payload === 'string') return payload;
  const parts = [];
  const push = (v) => {
    const s = String(v ?? '').trim();
    if (s) parts.push(s);
  };
  push(payload.content);
  for (const embed of payload.embeds ?? []) {
    const data = typeof embed?.toJSON === 'function'
      ? embed.toJSON() : embed;
    push(data?.title);
    push(data?.description);
    for (const f of data?.fields ?? []) push(`${f.name}: ${f.value}`);
  }
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    const data = typeof node.toJSON === 'function'
      && !Array.isArray(node) ? safeJson(node) : node;
    if (typeof data?.content === 'string') push(data.content);
    const kids = data?.components ?? node.components ?? [];
    if (Array.isArray(kids)) kids.forEach(walk);
  };
  for (const comp of payload.components ?? []) walk(comp);
  return parts.join('\n');
}
function safeJson(node) {
  try { return node.toJSON(); } catch { return node; }
}
