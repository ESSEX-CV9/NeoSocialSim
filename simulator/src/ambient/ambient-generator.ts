import type { ApiClient } from '../api-client.js';
import type { LoadedIdentity } from './identity/word-banks.js';
import { generateIdentity } from './identity/assembler.js';
import { logger } from '../logger.js';

/** 造出来的一张皮（还没登录、没头像——登录与头像归名册，避免重复 login-as）。 */
export interface AmbientSkin {
  userId: string;
  handle: string;
  displayName: string;
  style: string;
}

/**
 * 纯氛围号生成器：只做皮 + 建站号。身份走确定性组装器（handle 自检合法、不撞、不踩建号守卫），
 * 建号撞名（409）就换个身份重试。头像与登录不在这里（名册登录一次后顺手挂头像，省一次 login-as）。
 */
export class AmbientGenerator {
  private taken: Set<string>;

  constructor(
    private api: ApiClient,
    private adminToken: string,
    private identity: LoadedIdentity,
    seedHandles: string[],
  ) {
    this.taken = new Set(seedHandles.map((h) => h.toLowerCase()));
  }

  /** 造一个新号：生成身份 → 建站号（撞名重试）。成功返回皮，失败返回 null。 */
  async mint(rng: () => number): Promise<AmbientSkin | null> {
    for (let attempt = 0; attempt < 6; attempt++) {
      const id = generateIdentity(this.identity.grammar, this.identity.banks, rng, this.taken);
      if (!id) return null; // 语法/词库不足，重试也没用
      try {
        const created = await this.api.adminCreateUser(this.adminToken, { handle: id.handle, displayName: id.displayName });
        return { userId: String(created.id), handle: id.handle, displayName: id.displayName, style: id.style };
      } catch (err) {
        // 409 撞名或其他：handle 已在 taken（generateIdentity 加过），换个身份重试
        logger.warn(`氛围号建号失败（@${id.handle}，重试）：${String(err)}`);
      }
    }
    return null;
  }
}
