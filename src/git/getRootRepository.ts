import * as path from 'path'
import * as vscode from 'vscode'
import { Repository } from './git'

/** Whether `child` is `parent` itself or lives somewhere below it */
const contains = (parent: vscode.Uri, child: vscode.Uri) => {
  const relative = path.relative(parent.fsPath, child.fsPath)
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}

/** First repository that is not nested inside another one of the list */
const findOutermost = (repositories: Repository[]) =>
  repositories.find(
    (repository) => !repositories.some((other) => other !== repository && contains(other.rootUri, repository.rootUri))
  )

/**
 * Pick the repository of the project opened in the workspace.
 * The VS Code Git extension also opens submodules and other nested repositories,
 * in no guaranteed order, so the first of the list may not be the root project.
 */
export const getRootRepository = (
  repositories: Repository[],
  workspaceFolders: readonly vscode.WorkspaceFolder[] = vscode.workspace.workspaceFolders ?? []
): Repository | undefined => {
  for (const { uri } of workspaceFolders) {
    // The folder belongs to a repository: the closest one is the project
    const [closest] = repositories
      .filter((repository) => contains(repository.rootUri, uri))
      .sort((a, b) => b.rootUri.fsPath.length - a.rootUri.fsPath.length)
    if (closest) return closest

    // The folder holds repositories: skip the ones nested in another
    const inside = findOutermost(repositories.filter((repository) => contains(uri, repository.rootUri)))
    if (inside) return inside
  }

  return findOutermost(repositories)
}
