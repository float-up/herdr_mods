export function agentGroups(spaces, terminals) {
  const owners = new Map(), byAddress = new Map(terminals.map(t => [t.address, t]));
  const bySpace = new Map(spaces.map(s => [s.id, s]));
  const visit = (node, space, tab) => {
    if (node?.terminal && !owners.has(node.terminal)) owners.set(node.terminal, { space, tab });
    for (const child of node?.children ?? []) visit(child, space, tab);
  };
  for (const space of spaces) for (const tab of space.tabs) visit(tab.root, space, tab);
  const machineOf = address => address.includes('/') ? address.slice(0, address.lastIndexOf('/')) : null;
  const qualify = (machine, id) => machine && !id.includes('/') ? `${machine}/${id}` : id;
  function owner(terminal) {
    const seen = new Set();
    while (terminal && !seen.has(terminal.address)) {
      seen.add(terminal.address);
      if (owners.has(terminal.address)) return owners.get(terminal.address);
      const machine = machineOf(terminal.address), label = terminal.labels?.['herdr.space'];
      const space = label && bySpace.get(qualify(machine, label));
      if (space && (space.machine ?? null) === machine) {
        const tabLabel = terminal.labels?.['herdr.tab'];
        return { space, tab: space.tabs.find(t => t.id === (tabLabel && qualify(machine, tabLabel))) };
      }
      terminal = terminal.parent && byAddress.get(qualify(machine, terminal.parent));
    }
    return null;
  }
  const groups = new Map(spaces.map(space => [space.id, { id: space.id, space, agents: [] }]));
  for (const terminal of terminals.filter(t => t.status?.app || t.reported)) {
    const target = owner(terminal);
    const machine = machineOf(terminal.address);
    const id = target?.space.id ?? `unassigned:${machine ?? ''}`;
    if (!groups.has(id)) groups.set(id, { id, space: null, machine, agents: [] });
    groups.get(id).agents.push({ terminal, tab: target?.tab });
  }
  return [...groups.values()].filter(g => g.agents.length);
}
