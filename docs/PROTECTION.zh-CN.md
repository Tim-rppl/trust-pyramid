# 防护等级

[English](PROTECTION.md)

从第 1 档开始就行。每一档都在前一档上多防一点，哪一档都不是使用 Trust Pyramid 的前提。任何一档都不能保证代码是对的，重要的改动仍然要自己看。

| 等级 | 你要做的 | 防什么 | 不防什么 |
|---|---|---|---|
| [1. 本地](#第-1-档本地) | GitHub 上什么都不用设 | 忘了跑检查、重复犯错 | `--no-verify`、关掉钩子、改关卡脚本 |
| [2. CI 必需](#第-2-档ci-必需) | 设一次分支保护 | 同上，外加 CI 没过就合并 | 改工作流文件的 PR、用你的登录身份的 agent |
| [3. 关卡改动须批准](#第-3-档关卡改动须批准可选) | 代码所有者审批；agent 用独立身份（团队已有审批的可以不建） | 同上，外加没人批准的关卡改动 | 见[每一档都有的局限](#每一档都有的局限) |

`bash scripts/hook-status.sh` 会显示它能证实的等级。显示 unknown（未知）是说 GitHub 没有回答，或者你的登录身份无权读取这项设置，不代表防护已经开启。

第 2、3 档需要分支保护。GitHub Free 只给公开仓库提供，私有仓库没有（[各套餐说明](https://docs.github.com/en/get-started/learning-about-github/githubs-plans)）。没有分支保护时 CI 只起提示作用：合并前自己看检查结果，部署前再跑一遍同样的检查。

## 第 1 档：本地

安装时就装好了。每个克隆运行一次 `bash scripts/install-agent-hooks.sh`，把钩子打开。

- **防：** 检查没过时，agent 就结束任务或提交。
- **不防：** 跳过钩子或修改脚本的人。所有东西都在作者自己的机器上运行。

## 第 2 档：CI 必需

前提：默认分支上已有 `quality.yml`，并且至少有一个 PR 跑过 `policy` 和 `check`。

1. 在 GitHub 上打开仓库的 **Settings → Branches**，为 `main` 添加规则。
2. 打开 **Require a pull request before merging**。只有你一个人时，不要设必需的批准数：你不能批准自己的 PR。
3. 打开 **Require status checks to pass before merging**，加入 `policy` 和 `check`（装了 `smoke` 也加上）。不要加 `ai-review` 和 `review-gate`。
4. 每个检查的来源都选 **GitHub Actions**。如果选"任意来源"，凡是能推送代码的人都可以自己把检查标成通过。
5. 打开 **Do not allow bypassing the above settings**。不打开的话，这条规则管不住管理员。

也可以用 GitHub CLI。**这条命令会覆盖该分支现有的保护设置**，先看一眼现状（`gh api repos/OWNER/REPO/branches/main/protection`）：

```bash
gh api -X PUT repos/OWNER/REPO/branches/main/protection --input - <<'JSON'
{
  "required_status_checks": { "strict": false, "checks": [
    { "context": "policy", "app_id": 15368 }, { "context": "check", "app_id": 15368 } ] },
  "enforce_admins": true,
  "required_pull_request_reviews": { "required_approving_review_count": 0 },
  "restrictions": null
}
JSON
```

`15368` 就是 GitHub Actions。把 `"strict"` 改成 `true`，会另外要求分支先跟上最新的 `main`，这样期间新合并的规则也会生效；代价是每个 PR 合并前都要更新一次。

- **防：** 检查没过就合并；直接推送到 `main`；PR 靠放松规则、删检查、新增保护清单里的配置文件来过关；PR 的测试改写关卡脚本，好让 lint 错误溜过去（`policy` 不运行 PR 的任何代码）。
- **不防：** PR 在 `.github/workflows/` 里把检查换掉；某个测试让其他测试假装通过；agent 用你的登录身份修改这些设置。所以 `.github/` 和 `scripts/` 下的每处改动都要看。

## 第 3 档：关卡改动须批准（可选）

改动关卡（`.github/CODEOWNERS` 里列出的路径）的 PR 要等人批准，其他 PR 和第 2 档一样合并。

**需要给 agent 单独的身份吗？** GitHub 只认登录身份。agent 用你的身份，它开的 PR 就是你的 PR：你没法批准它，而你作为唯一的代码所有者，不经审批就能合并它。

- **已有审批的团队：** 不需要，前提是提交 agent 改动的人不是关卡文件的唯一所有者，并且由其他人批准。做第 3 步即可，保留原来的必需批准数。
- **只有一个人：** 需要。

### 步骤

1. **给 agent 建一个账号。** 由你本人注册，不能让 agent 去注册。GitHub [服务条款](https://docs.github.com/en/site-policy/github-terms/github-terms-of-service)允许在个人账号之外再有一个免费的机器账号，只能用于自动化任务，由你负责。
2. **邀请它：** **Settings → Collaborators → Add people**，再用新账号接受邀请。在个人仓库里，协作者可以推送和合并，但不是管理员。在组织仓库里，角色选 Write。
3. **要求关卡改动经你批准。** `.github/CODEOWNERS` 的每一行都写你或你的团队，不要写 agent 的账号。在 `main` 的规则里再打开 **Require review from Code Owners** 和 **Dismiss stale pull request approvals when new commits are pushed**。用上面的命令时，对应的是：

   ```json
   "required_pull_request_reviews": { "required_approving_review_count": 0,
     "require_code_owner_reviews": true, "dismiss_stale_reviews": true }
   ```

   必需批准数为 0 时，只有动到关卡的 PR 才等你批准。团队如果希望每个 PR 都有人审，就设成 1 或更多。
4. **让 agent 只用这个账号。** 在 agent 运行的地方用它登录（`gh auth login`，再运行 `gh auth setup-git`），并确认那里没有你自己的登录信息：能读到你的令牌，agent 就等于你。可以用电脑上另一个系统用户、容器或另一台机器来隔开。细粒度令牌（fine-grained token）目前不支持以协作者身份参与别人的仓库（[GitHub 列出的缺口](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens)）。
5. **验证。** 在 agent 运行的地方执行 `gh api user -q .login`，应当显示 agent 的账号。让 agent 开一个 PR，在 `scripts/check.sh` 里加一行注释：在你批准之前，它应当无法合并。你自己运行 `bash scripts/hook-status.sh`，应当显示 "CI required, gate changes need approval"。agent 那边运行时，审批一项可能显示 unknown，因为读取这项设置需要管理员权限。

也可以用 GitHub App 代替账号：它的令牌可以完全没有修改工作流的权限。但更麻烦，因为令牌会过期，需要有程序负责续期。

- **防：** agent 自己批准或合并对关卡（包括工作流文件）的改动，以及在你批准之后再追加提交。
- **不防：** 你没看就批准。

## 每一档都有的局限

- 测试、构建和类型检查要运行 PR 的代码，所以 PR 能影响它们的结果。测试和依赖的改动要自己看。
- 检查只能发现规则写到的问题。
- 管理员可以修改或关掉这些保护。

完整清单见 [gates.md](../skills/trust-pyramid/references/gates.md#known-bypasses)（英文）。

## 实测过什么

2026 年 12 月，在 github.com 上个人账号的一个公开仓库里测试。agent 由有写权限的 GitHub Actions 机器人扮演，没有测试第二个个人账号。

- 机器人不能直接推送到 `main`，不能批准自己的 PR，所有者批准之前也不能合并关卡改动；批准之后可以合并。再推送新提交，原来的批准就会作废。
- 必需批准数为 0、同时要求代码所有者审批时，没有动关卡的 PR 不用批准就能合并。所有者自己的关卡改动也一样。
- 手动设置的检查状态，在"任意来源"下能让 PR 放行，来源限定为 GitHub Actions 后不能。
- 没有 `workflows` 权限时，机器人推送工作流改动会被拒绝。
- PR 的测试改写 `scripts/` 后，`check` 变绿，`policy` 仍然失败，而且 `policy` 的日志里没有 PR 的安装脚本或测试。
