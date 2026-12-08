import * as assert from 'assert'
import { Uri, WorkspaceFolder } from 'vscode'
import { getRootRepository } from '../../../git/getRootRepository'
import { Repository } from '../../../git/git'

const repository = (path: string) => ({ rootUri: Uri.file(path) }) as Repository
const folder = (path: string, index = 0): WorkspaceFolder => ({ uri: Uri.file(path), name: path, index })

const pick = (repositories: string[], folders: string[]) =>
  getRootRepository(repositories.map(repository), folders.map(folder))?.rootUri.path

suite('getRootRepository', () => {
  test('prefers the root project over a submodule listed first', () => {
    assert.strictEqual(pick(['/project/libs/sub', '/project'], ['/project']), '/project')
  })

  test('picks the project containing the opened subfolder', () => {
    assert.strictEqual(pick(['/project/src/sub', '/project'], ['/project/src']), '/project')
  })

  test('picks the submodule when it is the opened folder', () => {
    assert.strictEqual(pick(['/project', '/project/libs/sub'], ['/project/libs/sub']), '/project/libs/sub')
  })

  test('skips submodules when the opened folder is above the project', () => {
    assert.strictEqual(pick(['/code/project/sub', '/code/project'], ['/code']), '/code/project')
  })

  test('follows the order of the workspace folders', () => {
    assert.strictEqual(pick(['/second', '/first'], ['/first', '/second']), '/first')
  })

  test('skips submodules when no repository matches the workspace', () => {
    assert.strictEqual(pick(['/project/sub', '/project'], ['/elsewhere']), '/project')
  })

  test('does not treat a sibling with the same prefix as nested', () => {
    assert.strictEqual(pick(['/project-tools', '/project'], ['/project']), '/project')
  })

  test('returns undefined without repositories', () => {
    assert.strictEqual(pick([], ['/project']), undefined)
  })
})
