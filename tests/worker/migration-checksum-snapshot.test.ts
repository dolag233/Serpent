/**
 * Golden migration checksum snapshot (Serpent-033e/ADR-0028 强化)。
 *
 * 2026-08-15 事故：两条开发线并行各自把迁移注册为 v37（sync vs
 * auto-analysis suppression）。一条线先打开了真实库，使该库的
 * schema_migrations 行固化了其中一个 checksum；另一条线把不同 SQL 挂到
 * 同一版本号后，verifyMigrationHistory 校验 checksum 不一致 → 旧库报
 * LIBRARY_CORRUPT（"所选文件夹不是有效的 Serpent 资源库"）。
 *
 * 守护：任何已发布迁移的 SQL（从而 checksum）一旦改动，本测试即红。
 * 新增迁移只允许在末尾追加版本号，且必须同步更新本快照。
 */
import { describe, expect, it } from 'vitest';

import { MIGRATIONS } from '../../src/worker/library-service';

const GOLDEN_CHECKSUMS: Record<number, string> = {
  1: '10cc4c4b8f7d7fbdeb58217b7e834bf1a681270b02698450630d4412b5b828b2',
  2: '7a7e996ead2997e693411a57a40ade357e0e6f34f49c86157ab59c96774ac5b8',
  3: 'a85371e263ae06611150e3fe78f84e545fb6d3c4dca7056575c66d42add9086b',
  4: '7fe1a8db5e835598ee61a5c433de4efdec1471054357e609aa8d0a3cb2eddef7',
  5: '478f1fae6e0625e6feacc89bec317571fae851e87416bbb31f57500ca86c86bc',
  6: 'b1592a2e79d0a7bbad3d1ef5084ba5257ecf6e7ec4e453883d83c0812ef42bb1',
  7: '09e778c75807fe0f8f13cc0812df5b681298ed244cf1f3c047c6d3aa881aad0e',
  8: '0de5736d87dbb7ee6ad0a49372f8a4874eb9fa3d967aa41fc11dd638d2f658cf',
  9: '5a4f13a4e3b38a2e6226f036b423ab5e17a4baa5ff8f8d22feac22a69bfde88b',
  10: 'a453e276e326e9a50918c363452114d7ccbe3930e631bdf164c001bb2cf13f83',
  11: 'e3e2b0d89771f3d5e069a39ca1c1240bd424011dc2da6124211817481a8a09ae',
  12: '1a4eac67bb2efdee5c99bf9952c53e6b771c64590aefe3bde2cd9ddab3db6a11',
  13: 'a555fca31162c88acec58fd18894801347aa8d0910f631d28a97ed6a00b4d5d0',
  14: '7b051d20afb2e090250d73d0f2d3e5e87a815e697108a88f801e1c7f96fb8504',
  15: 'bf70df46ed78bc668a527c68245366c5da3a2aa1d5b1a53e78fa9a38aabe0f71',
  16: '4a7abeca12fb90d69a734fbfb65338c9dc9151758980d6d6217714caf9a4a60c',
  17: 'db78631bf2c492c44e02acc9c01a647c4f8515eb2fe2547e31d61686ac694158',
  18: 'f48d484c2a1e15eb6dd44b2f75b58086357640241a34365d3daab650349aa24c',
  19: 'c93a2eb2739db79e38d61d0a7e406e77ce097a42b20f88e027a789b97b72cd88',
  20: '56717c3efc3fe002ba1cb7777643aada4d16dea8c262ffb2bbd70e59a80ed197',
  21: '7ae97b0125dd463f62d6486d67ee1f4fea2bbe8037d19a919b2cbfc3727b6c5b',
  22: '433d3f37e1379e2422fd3fda6bb7eabcb76033a6c3d2bca8a40deda17be07c38',
  23: '79888f7f88ec282d68cfbe96e22e0dc9b61630ab386e00fb4513f5aa47d7263a',
  24: '5c1efc1633904c2a6ff3bd46702851e1622c7233c8a81fc1c3d59df051871934',
  25: '641f1cc95714378a66948980652c1fd3773458c4a4d2996bcafb95596a982d34',
  26: '768aa843bd7456c8d870243332d4f7278287d11dcb9ad4666689d4037bea0aee',
  27: '7dc6f9927d613b15fca8393a9b17c2f88e05eb38ddaa9367c0994f03ea5d1a83',
  28: 'b7af3b7d40699ce2961689b18eebbbb8fa89246d3893ab19b558f4644830e7b0',
  29: '934c70e0de6b38a5119bccbb1c678d601dac9b16224c2b5728887047d70add47',
  30: '639e696480e3f3910d91674c6ac7dd3f7027aed06eecd919545e8c54a528a397',
  31: '6e218ba9992d63df6a2b9e10e115a4329fb7bd33480b999d099379be5f3b7d46',
  32: '87c85e5e68e2740a1361be5dadc13a42297bdb89f13301a6ac5eb4694c1bb140',
  33: 'eb0c75c6965e9f6350b147903f9351177e8935375afd75dd9dd30d97c2a6d4e2',
  34: 'c363dde03a81f5a4afd4d2a69b0d6f115e06e853baec8897021e4bcfa04969d4',
  35: 'b2b464e897b5deac51384093fcf27c219c2e16db6ea9b8895b1a69dea3f7fa49',
  36: '3a628a20356dad22217b3f1bd1140f2c67876eed9af91654b1aebb589a7def63',
  37: 'c164ffd38fd4fdfd1e092d90f8af1e9a7eeb182cfb1bad5f68ef6e853224f121',
  38: '32bd45e320759725f96c903bf2e9cc1a909f126f5d8d02b46e33d1a7f677620b',
  39: '5647cb4e7fe45e3bd54fd1659024ea437abaf3709c804b01324303a12eab3add',
  40: 'c6bb1f260093633e9c04baa6547e6106419b1d42aabae1ab8d7f36a66fad9865',
  41: 'c9a809b51424500a491080d1b81fb37063c79c7a749f0ce404a76631e1594a28',
  42: '3a86df8f177fec25fb2b3151fec8506ff1085293e775532534aa303f0a1d2b57',
  43: '93ac33493cf6d136e4db1d683fef2ff98252598026cb3259a8622900ce3203dc',
  44: 'eaa42e015b7a41b78b9bd487d4292f5446b8fca4db73684d3e5eeff7db12ff65',
  45: 'e511a0dcc8831447c1d95b40e50f0d9c7f2d3d675e061b6af880a23402e31717',
  46: '553f7a5ab5b2860b5e5982369de3152bcbc8db242eee5066b8caa5f59f46f667',
  47: 'cdc4174b6a124c6a970afcfc786fb1b14b0f1db61da64756613114677a15af21',
  48: '5431d3057e7616c17832c127ae548a7a14b90926b7ed8c9307e3e661a0f3cdc5',
  49: 'd593a8855e587060971c97d1892448ba526ab885dbdb71405930576e10b74fd7',
  50: '137dfaaa8853d6e19889ff010109e4e1192b2f4c362aa44f3950ed5968ec55a1',
  51: 'ea1236e1f06a7d9e867e9972501e53ef5cd6c44a3763d473f8e5df61243ebb42',
  52: 'a8d128be5e6a98429359364a081c140915a8f1f5ef41cdfd5cd84d161b548223',
  53: 'e16fa0f14d7430c41dfa12eeeac4cd7b342b795003ee8603db8b8f8e90fcff9e',
  54: 'fe71a803bdedbe80d3414be4d4287538c788a8d5fe3f108a1c8654d05e2849a5',
  55: '58970788995b80ef7fab34dc4b3dba0f9e6e710a1d76d068bc1b7bb1f6bb431b',
  56: '21bd759f647d3bdcd957f8679dc25e95764697d13f6f16039df26d8bb9b3c88b',
  57: '2cc0c2914f0f54b6d811274d1a72fcc6f94f63c91dba091b24c8cf78c23a138f',
  58: '05723c948856bc143275f1d60acda9661b5d9730331d0a95138b70276e529dbc',
  59: '26bd0ca9abcba142766fa3d9d3cb3b53db260b7c789a6ba28df6d4c2f2de9b94',
  60: 'ec395b8324fb1c87710ec597dff5915f8f669f52a815033700d15c97e444125d',
  61: '0ea42a9bbb2c5d0e18d2d8ed1b9e69b293d9084b5fcc2ab0916a8101aee67109',
  62: '6873ce8ebc96a28b2425b72b1d8e3bc504a293dff694a9d26bf9ed2c28993179',
  63: '41daf49ec5fe15ce629bf47f3a3d23b7a95c461a7d3c647448747055f0ca6aad',
  65: '0939ed949fb423a19b2301f09a8a1a01a2fbc131572fafd4bf6cb91021073024',
  64: '3ea639df09532d96d434c43692760d9acbf8a8f36a126fd496a9fb314809b4a1',
};

describe('golden migration checksum snapshot (Serpent-033e)', () => {
  it('every released migration keeps its exact checksum', () => {
    const snapshotVersions = Object.keys(GOLDEN_CHECKSUMS).map(Number).sort((a, b) => a - b);
    const migrationVersions = MIGRATIONS.map((migration) => migration.version);
    // 快照必须覆盖当前全部已发布版本（新迁移必须先落进快照）。这条纪律已经被漏过两次
    // （v49、v50），所以先给出可操作的失败信息，再退回数组比较，避免只看到一串数字 diff。
    const missingVersions = migrationVersions.filter(
      (version) => !(version in GOLDEN_CHECKSUMS),
    );
    if (missingVersions.length > 0) {
      throw new Error(
        `GOLDEN_CHECKSUMS 缺少 v${missingVersions.join('、v')}：新增迁移必须在同一改动里追加其 `
        + 'checksum（发布后即不可变，见 Serpent-033e）。直接跑本测试会打印实际值，'
        + '不要把已发布版本的 checksum 改成新值。\n'
        + MIGRATIONS.filter(({ version }) => missingVersions.includes(version))
          .map(({ version, checksum }) => `${version}: '${checksum}',`).join('\n'),
      );
    }
    expect(migrationVersions).toEqual(snapshotVersions);
    for (const migration of MIGRATIONS) {
      expect(
        migration.checksum,
        `migration v${migration.version} checksum changed — released migrations are immutable`,
      ).toBe(GOLDEN_CHECKSUMS[migration.version]);
    }
  });
});
