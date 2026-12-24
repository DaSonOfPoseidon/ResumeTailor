import { randomUUID } from 'node:crypto';
import {
  ResumeDocument,
  type ResumeEntry,
  type ResumeSection,
  type Unit,
} from '@resumetailor/shared';

// Resume documents about an invented person

export const unit = (text: string, kind: Unit['kind'] = 'bullet'): Unit => ({
  id: randomUUID(),
  revision: 1,
  kind,
  text,
  supportingFactRevisionIds: [],
});

export const bullets = (count: number, text = 'Automated the weekly build report') =>
  Array.from({ length: count }, (_, index) => unit(`${text} number ${index + 1}`));

export const entry = (parts: Partial<ResumeEntry> = {}): ResumeEntry => ({
  id: randomUUID(),
  containerId: null,
  title: null,
  org: null,
  dates: null,
  units: [],
  ...parts,
});

export const section = (heading: string, ...entries: ResumeEntry[]): ResumeSection => ({
  id: randomUUID(),
  heading,
  entries,
});

export const resume = (
  sections: ResumeSection[],
  parts: Partial<ResumeDocument> = {},
): ResumeDocument =>
  ResumeDocument.parse({
    schemaVersion: 1,
    header: {
      name: 'Robin Sample',
      emails: ['robin.sample@example.org'],
      phones: ['+1 202 555 0147'],
      addressLines: ['Springfield, USA'],
      urls: ['https://example.org/robin'],
    },
    sections,
    pageTarget: 1,
    ...parts,
  });

// A whole resume: one employer with four titles, three projects, education and skills
export function sampleResume(): ResumeDocument {
  const job = (title: string, start: string, end: string, ...texts: string[]) =>
    entry({
      org: 'Northwind Fiber Cooperative',
      title,
      dates: { start, end },
      units: texts.map((text) => unit(text)),
    });
  const project = (name: string, start: string, end: string, ...texts: string[]) =>
    entry({ title: name, dates: { start, end }, units: texts.map((text) => unit(text)) });
  return resume([
    section(
      'Summary',
      entry({
        units: [
          unit(
            'Software developer with field experience in fiber networks, who builds efficient internal tools in ' +
              'TypeScript, C# and SQL and writes the runbooks that keep them running.',
            'summary',
          ),
        ],
      }),
    ),
    section(
      'Experience',
      job(
        'Software Developer',
        '2025-03',
        'present',
        'Built an order-tracking service in TypeScript and PostgreSQL that replaced a shared spreadsheet used by ' +
          '14 field technicians.',
        'Cut the nightly billing export from 45 minutes to 6 minutes by batching queries and adding two indexes.',
        'Wrote the on-call runbook and the alert rules for five production services.',
      ),
      job(
        'Network Operations Technician',
        '2024-01',
        '2025-03',
        'Automated switch configuration checks with Python, which found 30+ drifted devices in the first run.',
        'Trained four new technicians on the provisioning workflow.',
      ),
      job(
        'Field Service Technician',
        '2022-06',
        '2024-01',
        'Installed and repaired fiber drops for residential and business customers.',
      ),
      job(
        'Warehouse Associate',
        '2021',
        '2022-06',
        'Kept the inventory of $2M in network equipment and reconciled it every quarter.',
      ),
    ),
    section(
      'Projects',
      project(
        'Trail Map Builder',
        '2025-06',
        'present',
        'A web app in Angular and NestJS that turns GPS traces into printable trail maps.',
        'Renders vector tiles offline, so a map can be checked without a signal.',
      ),
      project(
        'Greenhouse Controller',
        '2024-04',
        '2024-09',
        'Firmware and a dashboard that hold temperature within 1 °C using an ESP32 and MQTT.',
      ),
      project(
        'Recipe Indexer',
        '2023',
        '2023',
        'A command-line tool that reads scanned recipe cards and makes them searchable.',
      ),
    ),
    section(
      'Education',
      entry({
        org: 'Springfield State University',
        title: 'B.S. in Computer Science',
        dates: { start: null, end: '2026-12' },
        units: [
          unit('Coursework: distributed systems, databases, computer networks, operating systems.'),
        ],
      }),
    ),
    section(
      'Skills',
      entry({
        title: 'Languages',
        units: ['TypeScript', 'C#', 'Python', 'SQL', 'Bash'].map((skill) =>
          unit(skill, 'skill_item'),
        ),
      }),
      entry({
        title: 'Tools',
        units: ['Docker', 'PostgreSQL', 'Grafana', 'Git', 'Linux'].map((skill) =>
          unit(skill, 'skill_item'),
        ),
      }),
    ),
  ]);
}
