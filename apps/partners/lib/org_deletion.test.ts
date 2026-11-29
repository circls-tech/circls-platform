import { describe, expect, it } from 'vitest';
import type { TenantDeletionCheck } from '@/lib/api/types';
import {
  canDeleteOrganisation,
  nameConfirmed,
  onRecordLine,
  stillHeldLine,
  teamLosingAccess,
} from './org_deletion';

const NOTHING: TenantDeletionCheck = {
  members: 1,
  venues: 0,
  events: 0,
  memberships: 0,
  bookings: 0,
  upcomingBookings: 0,
  activeMembers: 0,
};

describe('canDeleteOrganisation', () => {
  const suspended = { status: 'suspended', isPlatform: false } as const;

  it('is for an Owner of a suspended organisation', () => {
    expect(canDeleteOrganisation({ ...suspended, myRole: 'owner' })).toBe(true);
  });

  it('is not for any other role', () => {
    for (const myRole of ['manager', 'staff', 'readonly'] as const) {
      expect(canDeleteOrganisation({ ...suspended, myRole })).toBe(false);
    }
  });

  it('waits for Circls to suspend the organisation', () => {
    expect(canDeleteOrganisation({ status: 'active', isPlatform: false, myRole: 'owner' })).toBe(false);
  });

  it('never covers Circls itself, a visiting super admin, or no organisation', () => {
    expect(canDeleteOrganisation({ status: 'suspended', isPlatform: true, myRole: 'owner' })).toBe(false);
    expect(canDeleteOrganisation({ ...suspended, myRole: 'owner', superAdminVisit: true })).toBe(false);
    expect(canDeleteOrganisation(undefined)).toBe(false);
  });
});

describe('the confirmation copy', () => {
  it('says who loses access', () => {
    expect(teamLosingAccess(1)).toBe('You lose');
    expect(teamLosingAccess(2)).toBe('You and 1 teammate lose');
    expect(teamLosingAccess(4)).toBe('You and 3 teammates lose');
    // An Owner is always a member; a count of 0 can only be a stale read.
    expect(teamLosingAccess(0)).toBe('You lose');
  });

  it('lists what is on record, skipping what there is none of', () => {
    expect(onRecordLine(NOTHING)).toBeNull();
    expect(onRecordLine({ ...NOTHING, venues: 1, events: 3, bookings: 14 })).toBe(
      '1 venue · 3 events · 14 bookings',
    );
    expect(onRecordLine({ ...NOTHING, memberships: 1 })).toBe('1 membership plan');
  });

  it('names what customers still hold', () => {
    expect(stillHeldLine(NOTHING)).toBeNull();
    expect(stillHeldLine({ ...NOTHING, upcomingBookings: 1 })).toBe('1 upcoming booking');
    expect(stillHeldLine({ ...NOTHING, upcomingBookings: 4, activeMembers: 2 })).toBe(
      '4 upcoming bookings and 2 running memberships',
    );
  });
});

describe('nameConfirmed', () => {
  it('matches the name whatever its case or outer spaces', () => {
    expect(nameConfirmed('  demo venue co ', 'Demo Venue Co')).toBe(true);
    expect(nameConfirmed('Demo Venue', 'Demo Venue Co')).toBe(false);
  });

  it('never matches an empty box', () => {
    expect(nameConfirmed('', 'Demo Venue Co')).toBe(false);
    expect(nameConfirmed('   ', '   ')).toBe(false);
  });
});
