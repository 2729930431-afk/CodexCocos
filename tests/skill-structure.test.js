const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const pluginRoot = path.resolve(__dirname, '..');

function readSkill(name) {
  return fs.readFileSync(path.join(pluginRoot, 'skills', name, 'SKILL.md'), 'utf8');
}

test('packages the core, editor-control, UI, scene, and prefab skills', () => {
  for (const name of ['codex-cocos', 'cocos-editor-control', 'cocos-ui', 'cocos-scene', 'cocos-prefab']) {
    const skill = readSkill(name);
    assert.match(skill, new RegExp(`^---\\r?\\nname: ${name}\\r?\\n`, 'u'));
    assert.match(skill, /\r?\ndescription: .+\r?\n---/u);
  }
});

test('keeps the static-first UI policy inside the UI skill', () => {
  const core = readSkill('codex-cocos');
  const ui = readSkill('cocos-ui');

  assert.doesNotMatch(core, /^## UI authoring policy$/mu);
  assert.match(ui, /static, serialized editor content by default/u);
  assert.match(ui, /user explicitly requests dynamic/u);
  assert.match(ui, /content inherently depends on runtime data/u);
  assert.match(ui, /keep the stable container and reusable visual structure serialized/u);
});
