// 表单结构定义：步骤可包含字段、附件与阶段结论。
export const FORM = {
  steps: [
    {
      id: 'step1', title: '基础信息',
      fields: [
        { id: 'applicant', label: '申请人', type: 'text', required: true },
        { id: 'region', label: '所属区域', type: 'select', options: ['华东', '华北', '华南'], required: true },
      ],
    },
    {
      id: 'step2', title: '资料与城市',
      fields: [
        { id: 'city', label: '城市（依赖 步骤1.所属区域）', type: 'dependent-select', dependsOn: 'field:step1.region', required: true },
      ],
      attachments: [
        { id: 'idCard', label: '身份证明', required: true, note: true },
      ],
    },
    {
      id: 'step3', title: '初审',
      conclusions: [
        { id: 'review', label: '初审结论', options: ['通过', '驳回', '待补充'], required: true },
      ],
      fields: [
        { id: 'comment', label: '初审备注', type: 'text' },
      ],
    },
    {
      id: 'step4', title: '补充材料',
      fields: [
        { id: 'extra', label: '补充说明', type: 'text', required: true },
      ],
      attachments: [
        { id: 'proof', label: '补充凭证', note: true },
      ],
    },
    {
      id: 'step5', title: '终审',
      conclusions: [
        { id: 'final', label: '终审结论', options: ['通过', '驳回'], required: true },
      ],
    },
  ],
};

// 依赖图边：source 变更时，仅 targets 中的步骤失效。
// source 形式：field:<step>.<field> / attachment:<step>.<attach> / conclusion:<step>.<concl>
export const GRAPH_EDGES = [
  { source: 'field:step1.region', targets: ['step2', 'step4'], note: '区域决定城市选项，并影响补充材料要求' },
  { source: 'attachment:step2.idCard', targets: ['step4'], note: '身份证明替换后需重新补充凭证' },
  { source: 'conclusion:step3.review', targets: ['step4', 'step5'], note: '初审结论影响补充材料与终审' },
  { source: 'field:step2.city', targets: ['step5'], note: '城市影响终审口径' },
];

export const STEP_MAP = Object.fromEntries(FORM.steps.map((s) => [s.id, s]));
