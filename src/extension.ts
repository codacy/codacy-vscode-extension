import * as vscode from 'vscode'
import { CommandType, wrapExtensionCommand } from './common/utils'
import Logger from './common/logger'
import { initializeApi } from './api'
import { configureAxiosProxy } from './common/proxy'
import { GitProvider } from './git/GitProvider'
import { getRootRepository } from './git/getRootRepository'
import { CodacyCloud } from './git/CodacyCloud'
import { PullRequestSummaryTree } from './views/PullRequestSummaryTree'
import { StatusBar } from './views/StatusBar'
import { IssueActionProvider, ProblemsDiagnosticCollection } from './views/ProblemsDiagnosticCollection'
import { Config } from './common/config'
import { AuthUriHandler, codacyAuth } from './auth'
import {
  IssueDetailsProvider,
  seeIssueDetailsCommand,
  seeCliIssueDetailsCommand,
  disablePatternCommand,
  disableCliPatternCommand,
} from './views/IssueDetailsProvider'
import { PullRequestsTree } from './views/PullRequestsTree'
import { PullRequestNode } from './views/nodes/PullRequestNode'
import { BranchIssuesTree } from './views/BranchIssuesTree'
import { SupportTree } from './views/SupportTree'
import { Account } from './codacy/Account'
import Telemetry from './common/telemetry'
import { decorateWithCoverage } from './views/coverage'
import { APIState, Repository as GitRepository } from './git/git'
import {
  CodacyMcpProvider,
  configureGuardrails,
  configureMCP,
  getCurrentIDE,
  isMCPConfigured,
  updateMCPConfig,
  updateMCPState,
} from './commands/configureMCP'
import { addRepository, joinOrganization } from './onboarding'
import { createOrUpdateRules } from './commands/createRules'
import { activateWebview } from './views/SetupView'

/**
 * Handle file creation events by running Codacy CLI config discover
 */
const handleFileCreation = async (filePath: string, codacyCloud: CodacyCloud) => {
  const ignorePaths = [
    '.git/',
    'node_modules/',
    '.codacy/',
    '.vscode/',
    '.windsurf/',
    '.cursor/',
    '.github/',
    'readme/',
  ]
  try {
    if (ignorePaths.some((path) => filePath.includes(path))) {
      return
    }

    // Skip if it's not a regular file
    const stat = await vscode.workspace.fs.stat(vscode.Uri.file(filePath))
    if (stat.type !== vscode.FileType.File) {
      return
    }

    Logger.debug(`File created: ${filePath}, running config discover...`)

    // Run config discover for the new file
    await codacyCloud.cli?.configDiscover(filePath)
  } catch (error) {
    Logger.warn(`Failed to run config discover for ${filePath}: ${error}`)
  }
}

/**
 * Helper function to register all extension commands
 * @param context
 */
const registerCommands = async (context: vscode.ExtensionContext, codacyCloud: CodacyCloud) => {
  const commands: Record<string, CommandType> = {
    'codacy.codacyAuth': codacyAuth,
    'codacy.joinOrganization': () => joinOrganization(codacyCloud),
    'codacy.addRepository': () => addRepository(codacyCloud),
    'codacy.signOut': () => {
      Config.storeApiToken(undefined)
      Config.updateOnboardingSkipped(undefined)
      Account.clear()
      codacyCloud.clear()
    },
    'codacy.refresh': () => codacyCloud.refresh(),
    'codacy.pr.load': () => codacyCloud.loadPullRequest(),
    'codacy.pr.refresh': () => codacyCloud.pullRequest?.refresh(),
    'codacy.pr.checkout': (node: PullRequestNode) => {
      codacyCloud.checkout(node.pullRequest)
    },
    'codacy.pullRequests.refresh': () => codacyCloud.refreshPullRequests(),
    'codacy.branchIssues.refresh': () => codacyCloud.branchIssues.refresh(),
    'codacy.showOutput': () => Logger.outputChannel.show(),
    'codacy.issue.seeDetails': seeIssueDetailsCommand,
    'codacy.cliIssue.seeDetails': seeCliIssueDetailsCommand,
    'codacy.issue.disablePattern': disablePatternCommand,
    'codacy.cliIssue.disablePattern': disableCliPatternCommand,
    'codacy.setupLocalAnalysis': async () => {
      await codacyCloud.cli?.setup()
    },
    'codacy.reinstallDependencies': async () => {
      await codacyCloud.cli?.reinstallDependencies()
    },
    'codacy.configureMCP': async () => {
      await configureMCP(codacyCloud.params)
    },
    'codacy.configureGuardrails': async () => {
      await configureGuardrails(codacyCloud.cli, codacyCloud.params)
    },
    'codacy.configureMCP.reset': async () => {
      await configureMCP(codacyCloud.params, true)
    },
    'codacy.configureMCP.generateRulesFile': async () => {
      await createOrUpdateRules(codacyCloud.params)
    },
    'codacy.onboarding.complete': () => {
      if (!codacyCloud.params) {
        Logger.error('Repository parameters are not available')
        return
      }
      const { provider, organization } = codacyCloud.params
      vscode.env.openExternal(
        vscode.Uri.parse(`https://app.codacy.com/organizations/${provider}/${organization}/dashboard`)
      )
      Config.updateOnboardingSkipped(false)
    },
    'codacy.configurePatterns': () => {
      if (!codacyCloud.params) {
        Logger.error('Cannot configure patterns: repository parameters are not available')
        return
      }
      const { provider, organization, repository } = codacyCloud.params
      vscode.env.openExternal(
        vscode.Uri.parse(`https://app.codacy.com/${provider}/${organization}/${repository}/patterns`)
      )
    },
  }

  Object.keys(commands).forEach((cmd) => {
    context.subscriptions.push(vscode.commands.registerCommand(cmd, wrapExtensionCommand(commands[cmd], cmd)))
  })
}

/**
 * Register built in git provider
 * @param context
 */
const registerGitProvider = async (context: vscode.ExtensionContext, codacyCloud: CodacyCloud) => {
  const git = await GitProvider.init()

  if (git) {
    // register events
    git.onDidOpenRepository(async (repo: GitRepository) => {
      // Submodules and other nested repositories must not replace the root project.
      // Compare paths: the Git API returns a new object on every access.
      if (getRootRepository(git.repositories)?.rootUri.fsPath !== repo.rootUri.fsPath) {
        Logger.debug(`Ignoring repository: ${repo.rootUri.fsPath}`)
        return
      }

      try {
        await codacyCloud.open(repo)
        // update MCP after repository is opened and params are available
        updateMCPConfig(codacyCloud.params).catch((error) => {
          Logger.warn(`Failed to update MCP config: ${error instanceof Error ? error.message : String(error)}`)
        })
      } catch (error) {
        Logger.error(`Failed to open repository: ${error instanceof Error ? error.message : String(error)}`)
      }
    })

    git.onDidCloseRepository((repo: GitRepository) => {
      codacyCloud.close(repo)
      // Only set context to false if there are truly no repositories left
      if (git.repositories.length === 0) {
        vscode.commands.executeCommand('setContext', 'codacy:hasProject', false)
      }
    })

    git.onDidChangeState(async (state: APIState) => {
      Logger.debug(`Git API state changed to: ${state}`)
      if (state === 'initialized') {
        const rootRepository = getRootRepository(git.repositories)
        if (rootRepository) {
          Logger.debug(`Git API initialized with ${git.repositories.length} repositories`)
          await codacyCloud.open(rootRepository)
          // Update MCP config after repository is opened and params are available
          await updateMCPConfig(codacyCloud.params)
        } else {
          Logger.appendLine('Git API initialized but no repositories found')
          codacyCloud.clear()
        }
      }
    })

    context.subscriptions.push(git)

    return git
  } else {
    // Only set context to false if Git is truly not available
    Logger.error('Native Git VSCode extension not found')
  }
}

/**
 * Entry point for the extension
 * @param context
 */
export async function activate(context: vscode.ExtensionContext) {
  Logger.appendLine('Codacy extension activated')
  context.subscriptions.push(Logger)
  context.subscriptions.push(new SupportTree(context))
  const setupViewProvider = activateWebview(context)

  // Apply proxy settings before any outbound calls (telemetry, API, etc.)
  configureAxiosProxy()

  // Initialize telemetry with anonymous ID
  Telemetry.init(context)

  // Track extension installation
  const hasBeenActivatedBefore = context.globalState.get<boolean>('codacy.hasBeenActivated')
  if (!hasBeenActivatedBefore) {
    Telemetry.track('extension_installed', {
      success: true,
    })
    context.globalState.update('codacy.hasBeenActivated', true)
  }

  // Re-apply proxy settings when the VS Code http configuration changes
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('http')) {
        configureAxiosProxy()
      }
    })
  )

  // Listen for workspace folder changes
  context.subscriptions.push(
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      const hasWorkspaceFolder = vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders.length > 0
      vscode.commands.executeCommand('setContext', 'codacy:hasProject', hasWorkspaceFolder)
    })
  )

  // Set initial workspace folder state
  const hasWorkspaceFolder = vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders.length > 0
  await vscode.commands.executeCommand('setContext', 'codacy:hasProject', hasWorkspaceFolder)

  await vscode.commands.executeCommand(
    'setContext',
    'codacy:supportsMCP',
    vscode.env.appName.toLowerCase().includes('cursor') ||
      vscode.env.appName.toLowerCase().includes('windsurf') ||
      (vscode.env.appName.toLowerCase().includes('code') &&
        !!(vscode.extensions.getExtension('github.copilot-chat') || vscode.extensions.getExtension('Github.copilot')))
  )
  await vscode.commands.executeCommand(
    'setContext',
    'codacy:automaticMcpInstallation',
    vscode.env.appName.toLowerCase().includes('code') &&
      !!(vscode.extensions.getExtension('github.copilot-chat') || vscode.extensions.getExtension('Github.copilot'))
  )

  if (hasWorkspaceFolder) {
    Logger.appendLine('Codacy extension activated with workspace folder')
    Config.init(context)

    initializeApi()

    const codacyCloud = new CodacyCloud()
    context.subscriptions.push(codacyCloud)

    // Set the CodacyCloud instance in the SetupViewProvider
    setupViewProvider?.setCodacyCloud(codacyCloud)

    const gitProvider = await registerGitProvider(context, codacyCloud)

    if (!gitProvider) {
      Logger.error('Native Git VSCode extension not found')
      return
    }

    context.subscriptions.push(gitProvider)

    const ide = getCurrentIDE()

    if (ide === 'vscode' || ide === 'insiders') {
      try {
        context.subscriptions.push(
          vscode.lm.registerMcpServerDefinitionProvider('codacyMcpProvider', new CodacyMcpProvider(context))
        )
      } catch (error) {
        Logger.warn(`Failed to register MCP server definition provider: ${error}`)
      }
    }

    // Configure MCP automatically
    await configureMCP(codacyCloud.params, isMCPConfigured())

    await registerCommands(context, codacyCloud)

    // add views
    const statusBar = new StatusBar(context, codacyCloud)

    // Create tree views with error handling - if one fails, others can still work
    try {
      context.subscriptions.push(new PullRequestSummaryTree(context, codacyCloud))
    } catch (error) {
      Logger.error(`Failed to initialize PullRequestView: ${error}`)
    }

    context.subscriptions.push(statusBar)

    try {
      context.subscriptions.push(new PullRequestsTree(context, codacyCloud))
    } catch (error) {
      Logger.error(`Failed to initialize OpenPullRequestsView: ${error}`)
    }

    try {
      context.subscriptions.push(new BranchIssuesTree(context, codacyCloud))
    } catch (error) {
      Logger.error(`Failed to initialize BranchIssuesView: ${error}`)
    }

    // initialize the problems diagnostic collection with status bar reference
    context.subscriptions.push(new ProblemsDiagnosticCollection(codacyCloud, statusBar))

    context.subscriptions.push(AuthUriHandler.register())

    context.subscriptions.push(
      vscode.languages.registerCodeActionsProvider(
        '*',
        new IssueActionProvider(() => codacyCloud.params, codacyCloud.cli)
      )
    )

    context.subscriptions.push(
      vscode.workspace.registerTextDocumentContentProvider('codacyIssue', new IssueDetailsProvider())
    )

    // listen for configuration changes
    context.subscriptions.push(
      Config.onDidConfigChange(() => {
        initializeApi()

        Account.current().then((user) => {
          if (user) Telemetry.identify(user, codacyCloud.organization)
        })

        // Skip opening the repository (which triggers a CLI update/config reset) when we only have a temporary token
        const rootRepository = getRootRepository(gitProvider.repositories)
        if (!Config.isTemporaryToken && rootRepository) {
          codacyCloud.open(rootRepository)
        }

        Logger.appendLine('Updating MCP config')

        // Update MCP config now that we have a token and perhaps a repository
        updateMCPConfig(codacyCloud.params)
      })
    )

    // listen for workspace configuration changes
    context.subscriptions.push(
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('codacy.cli.devMode')) {
          Config.updateDevMode()
        }
        if (e.affectsConfiguration('http')) {
          updateMCPConfig(codacyCloud.params)
        }
      })
    )

    // check for open repository
    const rootRepository = getRootRepository(gitProvider.repositories)
    if (gitProvider.state === 'initialized' && rootRepository) {
      Logger.debug(`Found ${gitProvider.repositories.length} repositories, opening the root one`)
      await codacyCloud.open(rootRepository)
    } else if (gitProvider.state === 'uninitialized') {
      Logger.debug('Git API is still initializing, will wait for state change event')
    } else {
      Logger.appendLine('No Git repositories found in workspace')
    }

    // coverage decoration
    const triggerCoverageDecoration = (editor: vscode.TextEditor | undefined) => {
      if (editor) {
        decorateWithCoverage(editor, editor.document.uri, codacyCloud.pullRequest)
      }
    }

    vscode.window.onDidChangeActiveTextEditor(triggerCoverageDecoration, null, context.subscriptions)

    const activeEditor = vscode.window.activeTextEditor
    if (activeEditor) {
      decorateWithCoverage(activeEditor, activeEditor?.document.uri, codacyCloud.pullRequest)
    }

    vscode.commands.registerCommand('codacy.pr.refreshCoverageDecoration', () => {
      if (vscode.window.activeTextEditor) {
        decorateWithCoverage(
          vscode.window.activeTextEditor,
          vscode.window.activeTextEditor?.document.uri,
          codacyCloud?.pullRequest
        )
      }
    })

    // coverage show/hide buttons
    vscode.commands.registerCommand('codacy.pr.toggleCoverage', (item: { onClick: () => void }) => {
      item.onClick()
    })

    // Listen for file creation and run config discover
    context.subscriptions.push(
      vscode.workspace.onDidCreateFiles(async (event) => {
        for (const file of event.files) {
          await handleFileCreation(file.fsPath, codacyCloud)
        }
      })
    )

    // Identify user if already authenticated
    if (Config.apiToken) {
      try {
        const user = await Account.current()
        if (user) {
          Telemetry.identify(user, codacyCloud.organization)
        }
      } catch (error) {
        Logger.debug(`Failed to identify user during activation: ${error}`)
      }
    }

    // Update initially
    await updateMCPState()
  }
}

// This method is called when your extension is deactivated
export function deactivate() {
  Logger.appendLine('Codacy extension deactivated')

  // Send analytics before deactivation
  Telemetry.track('extension_deactivated', {
    success: true,
  })

  return
}
