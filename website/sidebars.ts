import type { SidebarsConfig } from '@docusaurus/plugin-content-docs';

const sidebars: SidebarsConfig = {
  docsSidebar: [
    'README',
    {
      type: 'category',
      label: '用户文档',
      link: { type: 'doc', id: 'user-guide/README' },
      items: [
        'user-guide/installation',
        'user-guide/basics',
        'user-guide/search-and-filters',
        'user-guide/ai',
        'user-guide/sync',
        'user-guide/browser-extension',
        'user-guide/automation',
        'user-guide/plugins',
        'user-guide/troubleshooting',
      ],
    },
    {
      type: 'category',
      label: '扩展作者手册',
      link: { type: 'doc', id: 'manual/README' },
      items: [
        {
          type: 'category',
          label: '插件手册',
          items: [
            'manual/plugins/development',
            'manual/plugins/api-reference',
            'manual/plugins/best-practices',
            'manual/plugins/distribution-and-updates',
          ],
        },
        {
          type: 'category',
          label: '脚本手册',
          items: [
            'manual/scripts/development',
            'manual/scripts/api-reference',
          ],
        },
        {
          type: 'category',
          label: 'MCP 手册',
          items: [
            'manual/mcp/development',
            'manual/mcp/api-reference',
          ],
        },
      ],
    },
    {
      type: 'category',
      label: '开发文档',
      link: { type: 'doc', id: 'developer/README' },
      items: [
        'developer/setup',
        'developer/architecture',
        'developer/media-format-support',
        'developer/testing',
        'developer/build-packaging',
        'developer/workflow',
        'developer/contributing',
      ],
    },
  ],
};

export default sidebars;
