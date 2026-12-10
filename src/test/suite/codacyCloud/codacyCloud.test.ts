import * as assert from 'assert'
import { Uri } from 'vscode'
import { SinonSandbox, createSandbox } from 'sinon'
import { MockExtensionContext } from '../../mocks/MockExtensionContext'
import { CodacyCloud } from '../../../git/CodacyCloud'
import { MockRepository } from '../../mocks/MockRepository'
import { Repository as GitRepository } from '../../../git/git'

suite('Codacy Cloud Test Suite', () => {
  let context: MockExtensionContext
  let sinon: SinonSandbox
  let rm: CodacyCloud
  let repo: GitRepository

  setup(() => {
    sinon = createSandbox()
    context = new MockExtensionContext()
    rm = new CodacyCloud()
    repo = new MockRepository()
  })

  teardown(() => {
    context.dispose()
    sinon.restore()
    rm.dispose()
  })

  test('Open Repository', async () => {
    await rm.open(repo)

    // TODO: write some tests
  })

  test('Close Repository received as a different object', () => {
    Object.assign(rm, { _current: repo })
    const clear = sinon.stub(rm, 'clear').resolves()

    // The Git API returns a new object for the same repository on every access
    rm.close(new MockRepository())

    assert.strictEqual(clear.callCount, 1)
  })

  test('Close another Repository', () => {
    Object.assign(rm, { _current: repo })
    const clear = sinon.stub(rm, 'clear').resolves()
    const other = new MockRepository()
    other.rootUri = Uri.file('/other')

    rm.close(other)

    assert.strictEqual(clear.callCount, 0)
  })
})
