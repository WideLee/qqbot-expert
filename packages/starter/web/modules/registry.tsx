import React from 'react';
import { FileBarChart2 } from 'lucide-react';
import { GroupSummaryPage } from '../../../../modules/group-summary/src/ui/GroupSummaryPage';

export interface RegisteredModulePage {
  id: string;
  path: string;
  label: string;
  icon: React.ReactNode;
  component: React.FC;
}

export const REGISTERED_MODULE_PAGES: RegisteredModulePage[] = [
  {
    id: 'group-summary',
    path: '/modules/group-summary',
    label: '群聊总结与海报',
    icon: <FileBarChart2 size={15} />,
    component: GroupSummaryPage,
  },
];
