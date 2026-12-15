from django.contrib.auth import get_user_model
from django.test import TestCase
from django.urls import reverse

from .models import Problem, UserLogError


class UserLogErrorTests(TestCase):
    def setUp(self):
        self.user = get_user_model().objects.create_user(
            username='log-error-user',
            password='test-password',
        )
        self.client.force_login(self.user)
        self.problem = Problem.objects.create(
            title='Logging test',
            content='Run the code.',
            question_type='P',
            options='print("ok")',
        )

    def _post_log(self, execution_failed, errors):
        return self.client.post(reverse('savelog'), {
            'problem': self.problem.id,
            'solution': 'print("ok")',
            'solution_lines': 1,
            'console': '',
            'outcome': 'F',
            'seconds_in_code': 0,
            'seconds_to_begin': 0,
            'seconds_in_page': 0,
            'errors': errors,
            'execution_failed': str(execution_failed).lower(),
        })

    def test_incorrect_result_is_not_saved_as_execution_error(self):
        response = self._post_log(
            False,
            '["Resultado diferente do esperado"]',
        )

        self.assertEqual(response.status_code, 200)
        self.assertFalse(UserLogError.objects.exists())

    def test_same_error_on_different_test_lines_is_saved_once(self):
        response = self._post_log(
            True,
            """["NameError: name 'total' is not defined on line 3",
            "NameError: name 'total' is not defined on line 8",
            "TypeError: unsupported operand types"]""",
        )

        self.assertEqual(response.status_code, 200)
        self.assertCountEqual(
            UserLogError.objects.values_list('error', flat=True),
            [
                "NameError: name 'total' is not defined",
                'TypeError: unsupported operand types',
            ],
        )
