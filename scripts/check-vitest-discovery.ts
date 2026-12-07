import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { createVitest } from 'vitest/node'

const repoRoot = process.cwd()
// `.test-d.ts` fixtures are validated by workspace typechecks, not Vitest.
const testFilePattern = /\.(test|spec)\.[cm]?[jt]sx?$/

function normalize(file: string) {
    return file.split(path.sep).join('/')
}

function relativeToRepo(file: string) {
    return normalize(path.relative(repoRoot, file))
}

const vitest = await createVitest({ watch: false, run: true })

try {
    const projectResults = await Promise.all(
        vitest.projects.map(async project => {
            const { testFiles, typecheckTestFiles } =
                await project.globTestFiles()
            return {
                name: project.name,
                files: [...testFiles, ...typecheckTestFiles],
            }
        })
    )

    const discoveredFiles = new Set<string>()
    const emptyProjects: string[] = []

    for (const project of projectResults) {
        if (project.files.length === 0) {
            emptyProjects.push(project.name)
        }
        for (const file of project.files) {
            discoveredFiles.add(relativeToRepo(file))
        }
    }

    const trackedFiles = execFileSync('git', ['ls-files'], {
        cwd: repoRoot,
        encoding: 'utf8',
    })
        .split('\n')
        .filter(Boolean)

    const expectedFiles = trackedFiles.filter(
        file =>
            testFilePattern.test(file) &&
            !file.startsWith('apps/mobile/') &&
            !file.includes('/e2e/')
    )
    const missingFiles = expectedFiles.filter(
        file => !discoveredFiles.has(file)
    )

    for (const project of emptyProjects) {
        process.stderr.write(
            `::error::Vitest project '${project}' discovered no test files\n`
        )
    }
    for (const file of missingFiles) {
        process.stderr.write(`::error::No Vitest project discovers ${file}\n`)
    }

    if (emptyProjects.length > 0 || missingFiles.length > 0) {
        process.exitCode = 1
    } else {
        process.stdout.write(
            `Vitest discovery check passed: ${projectResults.length} projects, ${discoveredFiles.size} test files\n`
        )
    }
} finally {
    await vitest.close()
}
