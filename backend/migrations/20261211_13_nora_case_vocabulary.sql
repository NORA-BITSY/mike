-- Migration date: 2026-12-11

-- NORA case vocabulary. Design: docs/nora-case-vocabulary.md (phase U1 of
-- the universal litigation core).
--
-- Order kinds and requirement categories were child-welfare lists. This
-- adds values every practice area needs (a judgment, an injunction, a
-- payment, a filing, ...). Nothing is renamed or removed, so every stored
-- row stays valid. Which values a case offers is decided in code by its
-- practice area and jurisdiction pack, not here.

-- list: order_kind (lib/caseVocabulary.ts ORDER_KINDS; noraCaseVocabulary.migration.test.ts keeps them in step)
alter table public.nora_case_orders
  drop constraint if exists nora_case_orders_kind_check;
alter table public.nora_case_orders
  add constraint nora_case_orders_kind_check
    check (order_kind in ('temporary_custody', 'dispositional', 'permanency', 'revision',
                          'change_of_placement', 'visitation', 'other', 'scheduling',
                          'temporary', 'judgment', 'injunction', 'protective', 'discovery',
                          'dismissal', 'enforcement', 'modification', 'appellate_decision'));

-- list: category (lib/caseVocabulary.ts REQUIREMENT_CATEGORIES; noraCaseVocabulary.migration.test.ts keeps them in step)
alter table public.nora_case_requirements
  drop constraint if exists nora_case_requirements_category_check;
alter table public.nora_case_requirements
  add constraint nora_case_requirements_category_check
    check (category in ('condition_for_return', 'service', 'visitation', 'testing',
                        'assessment', 'communication', 'court_action', 'other', 'payment',
                        'filing', 'disclosure', 'appearance', 'conduct', 'property'));
