# M5 acceptance: admin API + snapshot + lore + NPC profiles + topics + content-pools + LLM config.
# Self-contained: creates a throwaway world and registers its own test accounts, then tears
# down (restore previous active world, delete test world). Does NOT depend on any seed world.
$ErrorActionPreference = 'Stop'
$api = 'http://127.0.0.1:3000/api'
$json = 'application/json; charset=utf-8'
$admin = @{ Authorization = 'Bearer dev-admin-key' }
$adminJson = @{ Authorization = 'Bearer dev-admin-key'; 'Content-Type' = 'application/json; charset=utf-8' }

function Post-Admin($uri, $body) {
  $b = if ($body) { $body | ConvertTo-Json -Depth 5 } else { '{}' }
  Invoke-RestMethod -Method Post -Uri $uri -Headers $adminJson -Body $b
}
function Put-Admin($uri, $body) {
  Invoke-RestMethod -Method Put -Uri $uri -Headers $adminJson -Body ($body | ConvertTo-Json -Depth 5)
}
function Get-Admin($uri) { Invoke-RestMethod -Method Get -Uri $uri -Headers $admin }
function Delete-Admin($uri) { Invoke-RestMethod -Method Delete -Uri $uri -Headers $admin -ErrorAction Stop }
function Patch-Admin($uri, $body) {
  Invoke-RestMethod -Method Patch -Uri $uri -Headers $adminJson -Body ($body | ConvertTo-Json -Depth 5)
}
function Get-StatusCode($scriptBlock) { try { & $scriptBlock | Out-Null; 200 } catch { [int]$_.Exception.Response.StatusCode } }

$pass = 0; $fail = 0
function Assert($name, $cond) {
  if ($cond) { $script:pass++; Write-Output "PASS  $name" } else { $script:fail++; Write-Output "FAIL  $name" }
}

# --- Setup: throwaway world + registered test accounts ---
$world = 'm5-verify'
$original = $null
try { $original = (Get-Admin "$api/admin/worlds/active").meta.id } catch {}

# LLM config is INSTANCE-level (data/llm-config.json, holds real API keys, not in git).
# The LLM Config section below overwrites it with a test provider, so snapshot the raw
# file bytes here and restore in teardown — otherwise every run destroys the user's keys.
$llmCfgPath = Join-Path $PSScriptRoot '..\data\llm-config.json'
$llmCfgSnapshot = $null
if (Test-Path $llmCfgPath) { $llmCfgSnapshot = [System.IO.File]::ReadAllBytes($llmCfgPath) }

# Best-effort pre-clean of a leftover test world from an aborted run.
try {
  $existing = (Get-Admin "$api/admin/worlds").worlds | Where-Object { $_.id -eq $world }
  if ($existing -and $original -ne $world) { Delete-Admin "$api/admin/worlds/$world" }
} catch {}

try {
  Post-Admin "$api/admin/worlds" @{ id = $world; name = 'M5 Verify World'; clock = @{ scale = 1; paused = $false } } | Out-Null
  Post-Admin "$api/admin/worlds/$world/activate" @{} | Out-Null

  $alice = Invoke-RestMethod -Method Post -Uri "$api/auth/register" -ContentType $json -Body '{"handle":"valice","displayName":"Verify Alice","password":"secret123"}'
  $aliceId = $alice.user.id
  $bob = Invoke-RestMethod -Method Post -Uri "$api/auth/register" -ContentType $json -Body '{"handle":"vbob","displayName":"Verify Bob","password":"secret123"}'
  $bobId = $bob.user.id

  # === Admin Posts ===
  Write-Output "`n--- Admin Posts ---"
  $post1 = Post-Admin "$api/admin/posts" @{ authorId = $aliceId; content = 'M5 test post' }
  Assert "admin create post returns id" ($post1.id -gt 0)

  $post2 = Post-Admin "$api/admin/posts" @{ authorId = $aliceId; content = 'backdated post'; createdAt = 1000000000000 }
  Assert "admin create post with custom timestamp" ($post2.id -gt 0)

  Assert "admin create post - missing user 404" ((Get-StatusCode { Post-Admin "$api/admin/posts" @{ authorId = 99999; content = 'x' } }) -eq 404)

  # === Admin Counts ===
  Write-Output "`n--- Admin Counts ---"
  Post-Admin "$api/admin/posts/$($post1.id)/counts" @{ likeCount = 10; viewCount = 100 } | Out-Null
  Assert "count injection succeeds" ($true)

  # === Folded Replies & Injected Reply Count ===
  Write-Output "`n--- Folded Replies ---"
  # createdAt 用远早于 L3 段 t1 的历史时间，免得这两条 bob→alice 回复污染后面 interactions-with 的时间过滤断言
  $realReply = Post-Admin "$api/admin/posts" @{ authorId = $bobId; content = 'real reply'; replyToId = $post1.id; createdAt = 1100000000000 }
  Post-Admin "$api/admin/posts/$($post1.id)/counts" @{ replyCount = 3 } | Out-Null
  $folded1 = Post-Admin "$api/admin/posts" @{ authorId = $bobId; content = 'folded reply'; replyToId = $post1.id; folded = $true; createdAt = 1100000001000 }
  Assert "folded reply created" ($folded1.id -gt 0)
  $pv = (Invoke-RestMethod "$api/posts/$($post1.id)").post
  Assert "replyCount = real + injected (folded not counted)" ($pv.replyCount -eq 4)
  Assert "injectedReplyCount exposed on PostView" ($pv.injectedReplyCount -eq 3)
  $normal = Invoke-RestMethod "$api/posts/$($post1.id)/replies"
  Assert "normal replies exclude folded" ((@($normal.items | Where-Object { $_.id -eq $folded1.id })).Count -eq 0 -and (@($normal.items | Where-Object { $_.id -eq $realReply.id })).Count -eq 1)
  $fold = Invoke-RestMethod "$api/posts/$($post1.id)/replies?folded=true"
  Assert "folded list contains folded only" ((@($fold.items)).Count -eq 1 -and $fold.items[0].id -eq $folded1.id -and $fold.items[0].folded -eq $true)
  Assert "folded without replyToId rejected 400" ((Get-StatusCode { Post-Admin "$api/admin/posts" @{ authorId = $bobId; content = 'x'; folded = $true } }) -eq 400)

  # === Admin Follows ===
  Write-Output "`n--- Admin Follows ---"
  $result = Post-Admin "$api/admin/follows" @{ pairs = @(@{ followerId = $bobId; followeeId = $aliceId }) }
  Assert "bulk follow returns created count" ($result.created -ge 0)

  # === Synthetic Follower Injection (L5-4) ===
  Write-Output "`n--- Synthetic Follower Injection ---"
  $folBefore = (Invoke-RestMethod "$api/users/valice").user.followerCount
  Post-Admin "$api/admin/users/$aliceId/follower-count" @{ injected = 5000 } | Out-Null
  $folAfter = (Invoke-RestMethod "$api/users/valice").user.followerCount
  Assert "injected follower count shows on profile (real + injected)" (($folAfter - $folBefore) -eq 5000)
  Post-Admin "$api/admin/users/$aliceId/follower-count" @{ injected = 8000 } | Out-Null
  Assert "follower injection is absolute (overwrites, not increments)" (((Invoke-RestMethod "$api/users/valice").user.followerCount - $folBefore) -eq 8000)
  Assert "follower injection missing user 404" ((Get-StatusCode { Post-Admin "$api/admin/users/99999/follower-count" @{ injected = 1 } }) -eq 404)
  Post-Admin "$api/admin/users/$aliceId/follower-count" @{ injected = 0 } | Out-Null  # 复位，不污染后续断言

  # === Verified At (manual setting) ===
  Write-Output "`n--- Verified At ---"
  $aliceTok = @{ Authorization = "Bearer $($alice.token)"; 'Content-Type' = $json }
  $vt1 = 1462060800000
  $vr = Invoke-RestMethod -Method Patch -Uri "$api/users/me" -Headers $aliceTok -Body (@{ verified = 'personal'; verifiedAt = $vt1 } | ConvertTo-Json)
  Assert "verifiedAt explicit value on verify" ($vr.user.verifiedAt -eq $vt1)
  $vt2 = 1525132800000
  $vr = Invoke-RestMethod -Method Patch -Uri "$api/users/me" -Headers $aliceTok -Body (@{ verifiedAt = $vt2 } | ConvertTo-Json)
  Assert "verifiedAt time-only update keeps type" (($vr.user.verified -eq 'personal') -and ($vr.user.verifiedAt -eq $vt2))
  $vr = Invoke-RestMethod -Method Patch -Uri "$api/users/me" -Headers $aliceTok -Body (@{ verified = 'personal' } | ConvertTo-Json)
  Assert "verifiedAt unchanged when omitted" ($vr.user.verifiedAt -eq $vt2)
  $vr = Invoke-RestMethod -Method Patch -Uri "$api/users/me" -Headers $aliceTok -Body (@{ verified = 'none' } | ConvertTo-Json)
  Assert "verifiedAt cleared on unverify" ($null -eq $vr.user.verifiedAt)

  # === Admin Import ===
  Write-Output "`n--- Admin Import ---"
  $import = Post-Admin "$api/admin/import" @{
    posts = @(@{ authorId = $aliceId; content = 'imported post 1' }, @{ authorId = $aliceId; content = 'imported post 2' })
  }
  Assert "bulk import creates posts" ($import.postsCreated -eq 2)

  # === Admin Users ===
  Write-Output "`n--- Admin Users ---"
  $users = Get-Admin "$api/admin/users"
  Assert "admin users list is non-empty" (@($users.users).Count -gt 0)

  # === Clock Control ===
  Write-Output "`n--- Clock Control ---"
  $clock = Post-Admin "$api/admin/worlds/clock" @{ type = 'pause' }
  Assert "clock pause" ($clock.clock.paused -eq $true)

  $clock = Post-Admin "$api/admin/worlds/clock" @{ type = 'resume' }
  Assert "clock resume" ($clock.clock.paused -eq $false)

  $clock = Post-Admin "$api/admin/worlds/clock" @{ type = 'setScale'; scale = 10 }
  Assert "clock setScale" ($clock.clock.scale -eq 10)

  Post-Admin "$api/admin/worlds/clock" @{ type = 'setScale'; scale = 1 } | Out-Null

  # === World Meta Update ===
  Write-Output "`n--- World Meta ---"
  $updated = Patch-Admin "$api/admin/worlds/$world" @{ description = 'M5 test description' }
  Assert "world meta PATCH" ($updated.world.description -eq 'M5 test description')

  # === Lore ===
  Write-Output "`n--- Lore ---"
  Put-Admin "$api/admin/lore/test-lore.md" @{ content = "# Test Lore`n`nThis is a test lore file." } | Out-Null
  $loreList = Get-Admin "$api/admin/lore"
  Assert "lore file created and listed" (@($loreList.files).Count -gt 0)

  $loreContent = Get-Admin "$api/admin/lore/test-lore.md"
  Assert "lore file readable" ($loreContent.content -like '*Test Lore*')

  Delete-Admin "$api/admin/lore/test-lore.md"
  $loreAfter = Get-Admin "$api/admin/lore"
  $testExists = @($loreAfter.files) | Where-Object { $_.filename -eq 'test-lore.md' }
  Assert "lore file deleted" ($testExists.Count -eq 0)

  # subfolder (wildcard route) + outlinks + full-text search
  Put-Admin "$api/admin/lore/world/geo.md" @{ content = "# Geo`n`nContinents and oceans." } | Out-Null
  Put-Admin "$api/admin/lore/world/main.md" @{ content = "# Main`n`nSee [[geo]] for the map." } | Out-Null
  $loreSub = Get-Admin "$api/admin/lore"
  $mainEntry = @($loreSub.files) | Where-Object { $_.filename -eq 'world/main.md' }
  Assert "lore subfolder file listed with relative path" (@($mainEntry).Count -eq 1)
  Assert "lore outlinks parsed from [[ ]]" (@($mainEntry.outlinks) -contains 'geo')
  $subRead = Get-Admin "$api/admin/lore/world/geo.md"
  Assert "lore subfolder file readable" ($subRead.content -like '*Continents*')
  $loreSearch = Get-Admin "$api/admin/lore/search?q=Continents"
  $searchHit = @($loreSearch.hits) | Where-Object { $_.filename -eq 'world/geo.md' }
  Assert "lore full-text search hits subfolder file" (@($searchHit).Count -eq 1)
  Delete-Admin "$api/admin/lore/world/geo.md"
  Delete-Admin "$api/admin/lore/world/main.md"
  $loreSubAfter = Get-Admin "$api/admin/lore"
  $subStill = @($loreSubAfter.files) | Where-Object { $_.filename -like 'world/*' }
  Assert "lore subfolder files deleted" (@($subStill).Count -eq 0)

  # === NPC Profiles (driving-mode model) ===
  Write-Output "`n--- NPC Profiles ---"
  $npc = Put-Admin "$api/admin/npc-profiles/$aliceId" @{ drivingMode = 'pure_sim'; interests = @('tech', 'music'); factions = @('testers') }
  Assert "npc profile created with driving mode" ($npc.drivingMode -eq 'pure_sim')

  $npcList = Get-Admin "$api/admin/npc-profiles"
  Assert "npc profile listed" (@($npcList.profiles).Count -gt 0)

  $npcGet = Get-Admin "$api/admin/npc-profiles/$aliceId"
  Assert "npc profile get by id" ($npcGet.interests -contains 'tech')

  Delete-Admin "$api/admin/npc-profiles/$aliceId"
  Assert "npc profile deleted" ((Get-StatusCode { Get-Admin "$api/admin/npc-profiles/$aliceId" }) -eq 404)

  # === Snapshots ===
  Write-Output "`n--- Snapshots ---"
  try { Delete-Admin "$api/admin/worlds/$world/snapshots/test-snap" } catch {}
  $snap = Post-Admin "$api/admin/worlds/snapshots" @{ name = 'test-snap'; description = 'M5 test' }
  Assert "snapshot created" ($snap.name -eq 'test-snap')

  $snapList = Get-Admin "$api/admin/worlds/$world/snapshots"
  Assert "snapshot listed" (@($snapList.snapshots).Count -gt 0)

  # Create a post after snapshot
  $postAfterSnap = Post-Admin "$api/admin/posts" @{ authorId = $aliceId; content = 'post after snapshot' }

  # Restore snapshot
  Post-Admin "$api/admin/worlds/$world/snapshots/test-snap/restore" | Out-Null
  Assert "snapshot restored" ($true)

  # Verify post-after-snapshot is gone (new login needed after restore)
  $aliceNew = (Invoke-RestMethod -Method Post -Uri "$api/auth/login" -ContentType $json -Body '{"handle":"valice","password":"secret123"}')
  $aliceAuth = @{ Authorization = "Bearer $($aliceNew.token)" }
  $checkPost = Get-StatusCode { Invoke-RestMethod "$api/posts/$($postAfterSnap.id)" -Headers $aliceAuth }
  Assert "post after snapshot is gone after restore" ($checkPost -eq 404)

  # Delete snapshot
  Delete-Admin "$api/admin/worlds/$world/snapshots/test-snap"
  $snapAfter = Get-Admin "$api/admin/worlds/$world/snapshots"
  $testSnapExists = @($snapAfter.snapshots) | Where-Object { $_.name -eq 'test-snap' }
  Assert "snapshot deleted" ($testSnapExists.Count -eq 0)

  # === Topics ===
  Write-Output "`n--- Topics ---"
  $topic = Post-Admin "$api/admin/topics" @{ title = 'Test Topic'; description = 'A test'; heat = 0.7; tags = @('tech', 'gaming') }
  Assert "topic created" ($topic.id -gt 0)
  Assert "topic stage is emerging" ($topic.stage -eq 'emerging')
  Assert "topic heat" ($topic.heat -eq 0.7)

  $topicList = Get-Admin "$api/admin/topics"
  Assert "topic listed" (@($topicList.topics).Count -gt 0)

  $updated = Patch-Admin "$api/admin/topics/$($topic.id)" @{ stage = 'peak'; heat = 1.0 }
  Assert "topic updated to peak" ($updated.stage -eq 'peak')

  Delete-Admin "$api/admin/topics/$($topic.id)"
  $afterDelete = Get-Admin "$api/admin/topics"
  $exists = @($afterDelete.topics) | Where-Object { $_.id -eq $topic.id }
  Assert "topic deleted" ($exists.Count -eq 0)

  # === Content Pools (legacy flat string[] admin endpoints) ===
  Write-Output "`n--- Content Pools ---"
  Post-Admin "$api/admin/content-pools" @{ poolType = 'scene'; key = 'test-scene'; items = @('hello', 'world', 'test') } | Out-Null
  $pools = Get-Admin "$api/admin/content-pools"
  Assert "scene pool created" ($pools.scenePools.'test-scene'.Count -eq 3)

  Post-Admin "$api/admin/content-pools" @{ poolType = 'topic'; key = 'test-topic'; items = @('topic item 1', 'topic item 2') } | Out-Null
  $pools2 = Get-Admin "$api/admin/content-pools"
  Assert "topic pool created" ($pools2.topicPools.'test-topic'.Count -eq 2)

  Delete-Admin "$api/admin/content-pools/scene/test-scene"
  Delete-Admin "$api/admin/content-pools/topic/test-topic"
  $pools3 = Get-Admin "$api/admin/content-pools"
  Assert "pools cleared" ($null -eq $pools3.scenePools.'test-scene')

  # === LLM Config ===
  Write-Output "`n--- LLM Config ---"
  $llmCfg = Get-Admin "$api/admin/llm-config"
  Assert "llm config GET succeeds" ($null -ne $llmCfg)

  $testProvider = @{ id = 'test-prov'; name = 'Test Provider'; source = 'deepseek'; baseUrl = ''; apiKey = 'test-key-12345678'; models = @('deepseek-chat') }
  Put-Admin "$api/admin/llm-config" @{ providers = @($testProvider); highModel = 'test-prov|deepseek-chat'; lowModel = 'test-prov|deepseek-chat' } | Out-Null
  $llmCfg2 = Get-Admin "$api/admin/llm-config"
  Assert "llm config saved with providers" (@($llmCfg2.providers).Count -eq 1)
  Assert "llm config API key masked" ($llmCfg2.providers[0].apiKey -like 'test-key*...*')
  Assert "llm config highModel set" ($llmCfg2.highModel -eq 'test-prov|deepseek-chat')

  # === No-auth guard ===
  Write-Output "`n--- Auth Guard ---"
  Assert "admin API rejects no auth" ((Get-StatusCode { Invoke-RestMethod "$api/admin/posts" -Method Post -ContentType $json -Body '{"authorId":1,"content":"x"}' }) -eq 401)
  Assert "admin API rejects bad key" ((Get-StatusCode { Invoke-RestMethod "$api/admin/posts" -Method Post -ContentType $json -Headers @{ Authorization = 'Bearer wrong-key' } -Body '{"authorId":1,"content":"x"}' }) -eq 401)

  # === L3 Retrieval: search filters + interactions endpoint ===
  Write-Output "`n--- L3 Retrieval ---"
  $t1 = 1200000000000; $t2 = 1200003600000; $t3 = 1200007200000; $t4 = 1200010800000
  $pA = Post-Admin "$api/admin/posts" @{ authorId = $aliceId; content = 'naginata prop build log day1'; createdAt = $t1 }
  $pB = Post-Admin "$api/admin/posts" @{ authorId = $bobId;   content = 'what material is the blade';   createdAt = $t2; replyToId = $pA.id }
  $pC = Post-Admin "$api/admin/posts" @{ authorId = $aliceId; content = 'pvc pipe wrapped in eva foam'; createdAt = $t3; replyToId = $pB.id }
  $pD = Post-Admin "$api/admin/posts" @{ authorId = $aliceId; content = 'naginata finished at last';    createdAt = $t4 }

  $sAuthor = (Invoke-RestMethod "$api/search/posts?q=naginata&author=valice").items
  Assert "search author filter hits valice posts" ((@($sAuthor | Where-Object { $_.id -eq $pA.id }).Count -eq 1) -and (@($sAuthor | Where-Object { $_.id -eq $pD.id }).Count -eq 1))
  Assert "search author filter excludes others" (@((Invoke-RestMethod "$api/search/posts?q=naginata&author=vbob").items).Count -eq 0)
  Assert "search unknown author returns empty page" (@((Invoke-RestMethod "$api/search/posts?q=naginata&author=no_such_user").items).Count -eq 0)
  $sFrom = (Invoke-RestMethod "$api/search/posts?q=naginata&from=$t4").items
  Assert "search from filter keeps only later post" ((@($sFrom).Count -eq 1) -and ($sFrom[0].id -eq $pD.id))
  $sTo = (Invoke-RestMethod "$api/search/posts?q=naginata&to=$t1").items
  Assert "search to filter keeps only earlier post" ((@($sTo).Count -eq 1) -and ($sTo[0].id -eq $pA.id))

  $ix = (Invoke-RestMethod "$api/users/valice/interactions-with/vbob").items
  Assert "interactions returns both directions" ((@($ix | Where-Object { $_.id -eq $pB.id }).Count -eq 1) -and (@($ix | Where-Object { $_.id -eq $pC.id }).Count -eq 1))
  Assert "interactions excludes top-level posts" (@($ix | Where-Object { $_.id -eq $pA.id -or $_.id -eq $pD.id }).Count -eq 0)
  Assert "interactions params reversible" (@((Invoke-RestMethod "$api/users/vbob/interactions-with/valice").items).Count -eq @($ix).Count)
  $ixQ = (Invoke-RestMethod "$api/users/valice/interactions-with/vbob?q=material").items
  Assert "interactions keyword filter" ((@($ixQ).Count -eq 1) -and ($ixQ[0].id -eq $pB.id))
  $ixFrom = (Invoke-RestMethod "$api/users/valice/interactions-with/vbob?from=$t3").items
  Assert "interactions time filter" ((@($ixFrom).Count -eq 1) -and ($ixFrom[0].id -eq $pC.id))
  Assert "interactions unknown handle 404" ((Get-StatusCode { Invoke-RestMethod "$api/users/valice/interactions-with/no_such_user" }) -eq 404)

  # === Reply children (楼中楼部分展开) ===
  Write-Output "`n--- Reply Children ---"
  # pA(valice) <- pB(vbob) <- pC(valice, t3) ；再给 pB 加一条更早的第三方子回复，验证楼主优先
  $pE = Post-Admin "$api/admin/posts" @{ authorId = $bobId; content = 'earlier third-party subreply'; createdAt = ($t2 + 600000); replyToId = $pB.id }
  $noChild = (Invoke-RestMethod "$api/posts/$($pA.id)/replies").items
  Assert "replies without children param stay bare" ($null -eq $noChild[0].children)
  $withChild = (Invoke-RestMethod "$api/posts/$($pA.id)/replies?children=2").items
  $pbItem = @($withChild | Where-Object { $_.id -eq $pB.id })[0]
  Assert "children attached under reply" (@($pbItem.children).Count -eq 2)
  $one = (Invoke-RestMethod "$api/posts/$($pA.id)/replies?children=1").items
  $pbOne = @($one | Where-Object { $_.id -eq $pB.id })[0]
  Assert "focal author's subreply picked first" ((@($pbOne.children).Count -eq 1) -and ($pbOne.children[0].id -eq $pC.id))
  # 链下钻：pB(vbob) <- pC(valice) <- pF(vbob 再回) —— children=3 应沿链带出 pF，再用 pE 补足
  $pF = Post-Admin "$api/admin/posts" @{ authorId = $bobId; content = 'chain reply back'; createdAt = ($t3 + 600000); replyToId = $pC.id }
  $chain = (Invoke-RestMethod "$api/posts/$($pA.id)/replies?children=3").items
  $pbChain = @($chain | Where-Object { $_.id -eq $pB.id })[0]
  $chainIds = @($pbChain.children | ForEach-Object { $_.id })
  Assert "chain descent covers back-and-forth" ((@($chainIds).Count -eq 3) -and ($chainIds[0] -eq $pC.id) -and ($chainIds[1] -eq $pF.id) -and ($chainIds -contains $pE.id))

  # === Media Alt (L4c: 替代文字 = 视觉描述沉淀位) ===
  Write-Output "`n--- Media Alt ---"
  $pngB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
  $pngPath = Join-Path $env:TEMP 'm5-verify-alt.png'
  [System.IO.File]::WriteAllBytes($pngPath, [Convert]::FromBase64String($pngB64))
  $aliceTok = $aliceNew.token
  $bobLogin = Invoke-RestMethod -Method Post -Uri "$api/auth/login" -ContentType $json -Body '{"handle":"vbob","password":"secret123"}'
  $up = curl.exe -s -X POST "$api/media/upload" -H "Authorization: Bearer $aliceTok" -F "file=@$pngPath;type=image/png" | ConvertFrom-Json
  $mid = $up.media.id
  Assert "media upload for alt test" ($mid -gt 0)
  $mv = Invoke-RestMethod "$api/media/$mid" -Headers @{ Authorization = "Bearer $aliceTok" }
  Assert "media view alt defaults null" ($null -eq $mv.media.alt)
  $patched = Invoke-RestMethod -Method Patch -Uri "$api/media/$mid/alt" -Headers @{ Authorization = "Bearer $aliceTok"; 'Content-Type' = $json } -Body '{"alt":"a tiny test png"}'
  Assert "alt patched and echoed in view" ($patched.media.alt -eq 'a tiny test png')
  $mv2 = Invoke-RestMethod "$api/media/$mid" -Headers @{ Authorization = "Bearer $aliceTok" }
  Assert "alt persisted (re-read)" ($mv2.media.alt -eq 'a tiny test png')
  Assert "alt owner-only (other user 400)" ((Get-StatusCode { Invoke-RestMethod -Method Patch -Uri "$api/media/$mid/alt" -Headers @{ Authorization = "Bearer $($bobLogin.token)"; 'Content-Type' = $json } -Body '{"alt":"x"}' }) -eq 400)
  $cleared = Invoke-RestMethod -Method Patch -Uri "$api/media/$mid/alt" -Headers @{ Authorization = "Bearer $aliceTok"; 'Content-Type' = $json } -Body '{"alt":""}'
  Assert "alt cleared with empty string" ($null -eq $cleared.media.alt)
  Assert "media view unknown id 404" ((Get-StatusCode { Invoke-RestMethod "$api/media/999999" -Headers @{ Authorization = "Bearer $aliceTok" } }) -eq 404)
  Remove-Item $pngPath -Force

  # === Simulator Status ===
  Write-Output "`n--- Simulator Status ---"
  $simStatus = Invoke-RestMethod "$api/simulator/status"
  Assert "simulator status endpoint" ($null -ne $simStatus)
}
finally {
  # Teardown: restore previous active world, then delete the throwaway test world.
  if ($original -and $original -ne $world) { try { Post-Admin "$api/admin/worlds/$original/activate" @{} | Out-Null } catch {} }
  try { Delete-Admin "$api/admin/worlds/$world" } catch {}
  # Restore the instance-level LLM config the test overwrote (byte-exact; delete if it didn't exist).
  if ($null -ne $llmCfgSnapshot) { [System.IO.File]::WriteAllBytes($llmCfgPath, $llmCfgSnapshot) }
  elseif (Test-Path $llmCfgPath) { Remove-Item $llmCfgPath -Force }
}

# === Summary ===
Write-Output "`n=========================================="
Write-Output "M5 Admin API: $pass passed, $fail failed"
if ($fail -gt 0) { exit 1 }
