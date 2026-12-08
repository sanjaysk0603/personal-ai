const TIME_ZONE = 'Asia/Kolkata';

module.exports = {
  name: 'get_current_datetime',
  description: 'Get the current date and time in Asia/Kolkata. Use this to resolve relative dates or times.',
  parameters: { type: 'object', properties: {} },
  execute() {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: TIME_ZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(new Date());
    const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
    const iso = `${values.year}-${values.month}-${values.day}T${values.hour}:${values.minute}:${values.second}+05:30`;
    const display = new Intl.DateTimeFormat('en-IN', {
      timeZone: TIME_ZONE,
      dateStyle: 'full',
      timeStyle: 'long',
    }).format(new Date());

    return { iso, timeZone: TIME_ZONE, display };
  },
};
