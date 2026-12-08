import { describe, it, expect } from 'vitest';
import { isValidType, mapType, checkValueAgainstType } from './typeValidator';

describe('typeValidator Utility', () => {
  describe('isValidType', () => {
    it('validates primitive types', () => {
      expect(isValidType('number')).toBe(true);
      expect(isValidType('string')).toBe(true);
      expect(isValidType('boolean')).toBe(true);
      expect(isValidType('void')).toBe(true);
    });

    it('validates generic types', () => {
      expect(isValidType('array<number>')).toBe(true);
      expect(isValidType('matrix<string>')).toBe(true);
      expect(isValidType('tree<number>')).toBe(true);
      expect(isValidType('array<array<number>>')).toBe(true);
    });

    it('rejects invalid types', () => {
      expect(isValidType('int')).toBe(false);
      expect(isValidType('array')).toBe(false);
      expect(isValidType('array<>')).toBe(false);
      expect(isValidType('number<int>')).toBe(false);
    });
  });

  describe('mapType', () => {
    it('maps to C++', () => {
      expect(mapType('cpp', 'number')).toBe('int');
      expect(mapType('cpp', 'array<number>')).toBe('vector<int>');
      expect(mapType('cpp', 'tree<number>')).toBe('TreeNode*');
    });

    it('maps to Java', () => {
      expect(mapType('java', 'number')).toBe('int');
      expect(mapType('java', 'array<number>')).toBe('int[]');
      expect(mapType('java', 'matrix<number>')).toBe('int[][]');
    });

    it('maps to Go', () => {
      expect(mapType('go', 'number')).toBe('int');
      expect(mapType('go', 'array<number>')).toBe('[]int');
    });
  });

  describe('checkValueAgainstType', () => {
    it('accepts values that fit', () => {
      expect(checkValueAgainstType(5, 'number')).toBeNull();
      expect(checkValueAgainstType('a', 'string')).toBeNull();
      expect(checkValueAgainstType(true, 'boolean')).toBeNull();
      expect(checkValueAgainstType([1, 2], 'array<number>')).toBeNull();
      expect(checkValueAgainstType([[1], [2, 3]], 'matrix<number>')).toBeNull();
      expect(checkValueAgainstType([1, null, 3], 'tree<number>')).toBeNull();
    });
    it('explains values that do not', () => {
      expect(checkValueAgainstType('5', 'number')).toBe('expected a number, got a string');
      expect(checkValueAgainstType(5, 'string')).toBe('expected a string, got a number');
      expect(checkValueAgainstType('true', 'boolean')).toBe('expected true or false, got a string');
      expect(checkValueAgainstType(5, 'array<number>')).toBe('expected an array, got a number');
      expect(checkValueAgainstType([1, 'x'], 'array<number>')).toBe('item 2: expected a number, got a string');
      expect(checkValueAgainstType([1, 2], 'matrix<number>')).toBe('item 1: expected an array, got a number');
      expect(checkValueAgainstType(null, 'number')).toBe('expected a number, got null');
    });
    it('does not fail on an unknown type', () => {
      expect(checkValueAgainstType(5, 'widget')).toBeNull();
    });
  });
});
