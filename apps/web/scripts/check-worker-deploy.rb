# Static only: parse YAML and verify the production deployment contract.
# No registry credentials, network calls, Docker push, or webhook execution.
require 'yaml'
require 'open3'
def check(condition, message)
  abort("Worker deploy contract: #{message}") unless condition
end
path = File.expand_path('../../../.github/workflows/deploy.yml', __dir__)
raw = File.read(path)
workflow = YAML.safe_load(raw)
# Psych YAML 1.1 may parse the GitHub Actions key "on" as boolean true.
events = workflow.fetch('on') { workflow.fetch(true) }
check(events.keys.sort == %w[push workflow_dispatch], 'unexpected events')
check(events.fetch('push').fetch('branches') == ['main'], 'push must be main-only')
check(events.fetch('push').fetch('paths') == ['apps/worker/**'], 'worker path filter changed')
check(workflow.fetch('permissions') == {'contents'=>'read','packages'=>'write'}, 'minimum token permissions required')
check(!raw.include?('GH_PAT'), 'legacy PAT dependency')
jobs = workflow.fetch('jobs')
check(jobs.keys == ['build-and-push'], 'unexpected unguarded job')
job = jobs.fetch('build-and-push')
check(job.fetch('if') == "github.ref == 'refs/heads/main'", 'manual dispatch must be main-only')
check(!job.key?('permissions'), 'job must inherit minimal permissions')
steps = job.fetch('steps')
check(steps.map { |s| s['uses'] || s['name'] } == [
 'actions/checkout@v4', 'docker/setup-buildx-action@v3',
 'docker/login-action@v3', 'docker/metadata-action@v5',
 'docker/build-push-action@v6', 'Trigger Coolify webhook'
], 'unexpected deployment sequence')
login = steps[2].fetch('with')
check(login == {'registry'=>'ghcr.io','username'=>'${{ github.actor }}','password'=>'${{ secrets.GITHUB_TOKEN }}'}, 'GHCR login must use repository token')
meta = steps[3]
check(meta.fetch('id') == 'meta', 'metadata output ID mismatch')
check(meta.fetch('with').fetch('images') == 'ghcr.io/${{ github.repository }}/worker', 'wrong worker image')
check(meta.fetch('with').fetch('tags').lines.map(&:strip) == [
 'type=raw,value=latest,enable={{is_default_branch}}','type=sha,prefix={{branch}}-'
], 'tag contract changed')
build = steps[4].fetch('with')
check(build.fetch('context') == 'apps/worker' && build.fetch('push') == true, 'worker build contract changed')
check(build.fetch('tags') == '${{ steps.meta.outputs.tags }}' && build.fetch('labels') == '${{ steps.meta.outputs.labels }}', 'metadata not forwarded')
check(build.fetch('platforms') == 'linux/amd64', 'platform changed')
hook = steps[5]
check(hook.fetch('env') == {'COOLIFY_WEBHOOK_URL'=>'${{ secrets.COOLIFY_WEBHOOK_URL }}','DEPLOY_SHA'=>'${{ github.sha }}'}, 'webhook secret must be injected via environment')
script = hook.fetch('run')
check(!script.include?('${{'), 'no expression interpolation into shell')
check(script.include?('set -euo pipefail') && script.include?('--fail') && script.include?('--output /dev/null') && script.include?('2[0-9][0-9]') && script.include?('exit 1'), 'webhook must fail closed without logging response')
check(steps.none? { |s| s.key?('continue-on-error') || s.key?('if') }, 'unexpected step bypass')
_, status = Open3.capture2e('bash','-n',stdin_data: script)
check(status.success?, 'invalid webhook shell syntax')
puts 'Worker deploy contract verified (offline; no deployment performed).'
