export function workspace(list, documents, host) {
  const terminals = list.terminals.filter(t => t.state === 'live');
  const machines = (list.machines ?? []).filter(m => !m.temporary);
  const qualify = (machine, id) => machine ? `${machine}/${id}` : id;
  const spaces = [];
  for (const { machine, value, error } of documents) {
    if (error) continue;
    for (const space of value?.spaces ?? []) {
      const mapNode = node => {
        if (!node || typeof node !== 'object') return null;
        if (node.content?.terminal) return { id: node.id, weight: node.weight, type: 'terminal', terminal: qualify(machine, node.content.terminal) };
        if (node.content?.mod) return { id: node.id, weight: node.weight, type: 'mod', mod: node.content.mod };
        return { id: node.id, type: node.type === 'column' ? 'column' : 'row', weight: node.weight,
          children: (node.children ?? []).map(mapNode).filter(Boolean) };
      };
      spaces.push({ id: qualify(machine, space.id), machine, folder: space.folder,
        name: space.name || space.folder?.split('/').filter(Boolean).at(-1) || 'Home',
        tabs: (space.tabs ?? []).map((tab, i) => ({ id: qualify(machine, tab.id), name: tab.name || `${i + 1}`, root: mapNode(tab.root) })) });
    }
  }
  return { host, machines, spaces, terminals, errors: documents.filter(d => d.error).map(d => ({ machine: d.machine, error: d.error })) };
}

export async function readWorkspace(core) {
  const list = await core.call('terminal.list');
  const machines = [null, ...(list.machines ?? []).filter(m => !m.temporary && m.state === 'connected').map(m => m.name)];
  const documents = await Promise.all(machines.map(async machine => {
    try { return { machine, ...(await core.call('doc.get', { name: 'herdr-app', on: machine })) }; }
    catch (error) { return { machine, error: error.message }; }
  }));
  return workspace(list, documents, core.hello.core.name);
}
