import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export class UserError extends Error {}

const NAME = /^[\p{L}\p{N}][\p{L}\p{N} _.-]{0,23}$/u;
const cleanJob = (job) => (typeof job === 'string' ? job.trim().slice(0, 4000) : '');
const UUID = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i;

/** The agents that have a table in the office. Each one is a name and a job on top of a normal chat. */
export function createAgents(file) {
  // A damaged file must stop startup, not silently empty the office.
  let agents = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
  const save = (next) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(next, null, 2));
    agents = next;
  };
  const find = (name) => agents.find((a) => a.name.toLowerCase() === String(name).trim().toLowerCase());

  return {
    list: () => agents,
    get: (id) => agents.find((a) => a.id === id),
    find,
    add({ name, job, chat }) {
      const clean = typeof name === 'string' ? name.trim() : '';
      if (!NAME.test(clean)) throw new UserError('Give the agent a name of 1 to 24 letters, numbers, spaces, dots or dashes.');
      if (find(clean)) throw new UserError(`There is already an agent named ${clean}.`);
      if (chat && !UUID.test(chat)) throw new UserError('Eris could not find that chat.');
      if (chat && agents.some((a) => a.id === chat)) throw new UserError('That chat already has a table.');
      const agent = { id: chat || crypto.randomUUID(), name: clean, job: cleanJob(job) };
      save([...agents, agent]);
      return agent;
    },
    setJob(id, job) {
      if (!agents.some((a) => a.id === id)) throw new UserError('That agent no longer has a table.');
      save(agents.map((a) => (a.id === id ? { ...a, job: cleanJob(job) } : a)));
    },
    remove: (id) => save(agents.filter((a) => a.id !== id)),
  };
}
