import assert from 'node:assert/strict'
import test from 'node:test'

import { denylisted } from '../lib/denylist.mjs'

test('matches whole app names only, ignoring case', () => {
  assert.equal(denylisted('Arc', ['arc']), true)
  assert.equal(denylisted('Search', ['Arc']), false)
  assert.equal(denylisted('Brave Browser', ['Brave']), false)
  assert.equal(denylisted('Arc', []), false)
})
