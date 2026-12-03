import test from 'node:test'
import assert from 'node:assert/strict'
import { initialRole } from '../../../src/lib/initialRole'

test('a stored role wins, including logged out, which the visitor chose', () => {
  for (const role of ['logged_out', 'hiring_manager', 'consultant', 'admin']) {
    assert.equal(initialRole(role, 'hiring_manager'), role)
    assert.equal(initialRole(role, undefined), role)
  }
})

test('with nothing stored the default role is used when it is a real role', () => {
  assert.equal(initialRole(null, 'hiring_manager'), 'hiring_manager')
  assert.equal(initialRole(null, 'admin'), 'admin')
})

test('with nothing stored and no usable default the visitor starts logged out, as before', () => {
  assert.equal(initialRole(null, undefined), 'logged_out')
  assert.equal(initialRole(null, ''), 'logged_out')
  assert.equal(initialRole(null, 'superuser'), 'logged_out')
})

test('a stored value that is not a role is ignored', () => {
  assert.equal(initialRole('superuser', undefined), 'logged_out')
  assert.equal(initialRole('superuser', 'consultant'), 'consultant')
})
